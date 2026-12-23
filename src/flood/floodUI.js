import * as itowns from 'itowns';
import { loadGrid, COSIA_LAYER } from './loadGrid.js';
import { LAND_CLASSES, DESEALED_CLASS } from './landcover.js';
import { createState, applyLandCover, resetState, step, stats } from './lisflood.js';
import { createGridFrame, createWaterMesh, createOverlayMesh, createOutline, DEPTH_RAMP } from './waterMesh.js';
import { addBrush } from './brush.js';

// Simulated area: a 400 m square around Lyon Part-Dieu, 2 m cells.
const AREA = { lon: 4.8575, lat: 45.7608, size: 400, dx: 2 };
const FRAME_BUDGET_MS = 10; // computing time per rendered frame
const SAMPLE_EVERY = 60; // s of simulated time between two history samples

const fmtVolume = v => `${Math.round(v).toLocaleString('fr-FR')} m³`;
const fmtArea = a => `${Math.round(a).toLocaleString('fr-FR')} m²`;
const fmtTime = (t) => {
    const m = Math.floor(t / 60);
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};

function createPanel() {
    const panel = document.createElement('div');
    panel.id = 'flood-panel';
    const legend = DEPTH_RAMP.map((s, i) => {
        const next = DEPTH_RAMP[i + 1];
        const label = next ? `${s[0] * 100} – ${next[0] * 100} cm` : `≥ ${s[0] * 100} cm`;
        return `<div class="legend-item"><span class="legend-swatch" style="background:rgba(${s[1]},${s[2]},${s[3]},${s[4]})"></span>${label}</div>`;
    }).join('');
    panel.innerHTML = `
        <h4>Inondation — méthode casier (LISFLOOD-FP)</h4>
        <div id="flood-status">Chargement du MNT, de CoSIA et de la BD TOPO…</div>
        <table id="flood-stats"></table>
        <canvas id="flood-chart" width="300" height="80"></canvas>
        <div class="flood-chart-legend"><span class="fc-current"></span>volume en surface
            <span class="fc-reference"></span>référence</div>
        <h4>Hauteur d'eau</h4>
        ${legend}
        <div class="legend-item"><span class="legend-swatch" style="background:rgba(46,204,113,0.6)"></span>Sol désimperméabilisé</div>
        <p class="flood-hint">Pinceau : cocher « Pinceau » dans le menu puis cliquer-glisser sur le quartier.</p>`;
    document.body.appendChild(panel);
    return panel;
}

function drawChart(canvas, history, reference, totalTime) {
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    const series = [history, reference].filter(Boolean);
    const vMax = Math.max(1, ...series.flatMap(h => h.map(s => s.stored)));
    const x = t => (t / totalTime) * (width - 2) + 1;
    const y = v => height - 2 - (v / vMax) * (height - 6);
    ctx.strokeStyle = '#ddd';
    ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
    [[reference, '#999', [4, 3]], [history, '#1f5fbf', []]].forEach(([h, color, dash]) => {
        if (!h || !h.length) { return; }
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        h.forEach((s, i) => (i ? ctx.lineTo(x(s.time), y(s.stored)) : ctx.moveTo(x(s.time), y(s.stored))));
        ctx.stroke();
    });
    ctx.setLineDash([]);
    ctx.fillStyle = '#666';
    ctx.font = '10px sans-serif';
    ctx.fillText(fmtVolume(vMax), 4, 11);
}

function sampleAt(history, time) {
    if (!history || !history.length) { return undefined; }
    let best = history[0];
    history.forEach((s) => { if (Math.abs(s.time - time) < Math.abs(best.time - time)) { best = s; } });
    return best;
}

/**
 * Flood simulation on a small neighbourhood: storage cells on the IGN DEM,
 * infiltration from CoSIA land cover, de-sealing brush and comparison with a
 * reference run.
 *
 * @param {itowns.GlobeView} view
 * @param {dat.GUI} gui - Parent dat.gui panel.
 */
export async function addFloodSimulation(view, gui) {
    const panel = createPanel();
    const status = panel.querySelector('#flood-status');
    const table = panel.querySelector('#flood-stats');
    const chart = panel.querySelector('#flood-chart');

    // CoSIA land cover, on the ground (off by default).
    const cosiaLayer = new itowns.ColorLayer('CoSIA', {
        source: new itowns.WMSSource({
            url: 'https://data.geopf.fr/wms-r',
            name: COSIA_LAYER,
            version: '1.3.0',
            crs: 'EPSG:4326',
            format: 'image/png',
            transparent: true,
            extent: { west: 4.568, east: 5.18, south: 45.437, north: 46.03 },
        }),
        transparent: true,
        opacity: 0.7,
    });
    view.addLayer(cosiaLayer).then(() => {
        cosiaLayer.visible = false;
        view.notifyChange(cosiaLayer);
    });

    let grid;
    try {
        grid = await loadGrid(AREA);
    } catch (error) {
        status.textContent = `Erreur de chargement : ${error.message}`;
        throw error;
    }

    const counts = new Map();
    grid.landClass.forEach((c) => { counts.set(c, (counts.get(c) || 0) + 1); });
    let zMin = Infinity;
    let zMax = -Infinity;
    grid.z.forEach((v) => { zMin = Math.min(zMin, v); zMax = Math.max(zMax, v); });
    console.info(`[flood] grille ${grid.nx} × ${grid.ny} (${grid.dx} m), z ${zMin.toFixed(1)} – ${zMax.toFixed(1)} m, ${grid.buildingCount} bâtiments BD TOPO`);
    console.info('[flood] occupation du sol :', Object.fromEntries([...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([c, n]) => [LAND_CLASSES[c].name, `${(100 * n / grid.landClass.length).toFixed(1)} %`])));

    const classes = LAND_CLASSES.map(c => ({ ...c }));
    const state = createState(grid, classes);
    const hidden = new Uint8Array(state.landClass.length);
    const updateHidden = () => {
        state.landClass.forEach((c, k) => { hidden[k] = classes[c].raise ? 1 : 0; });
    };
    updateHidden();

    const frame = createGridFrame(grid);
    const water = createWaterMesh(frame);
    const overlay = createOverlayMesh(frame, [46 / 255, 204 / 255, 113 / 255, 0.55]);
    const outline = createOutline(frame);
    view.scene.add(water, overlay, outline);
    const desealedMask = () => state.landClass.map(c => (c === DESEALED_CLASS ? 1 : 0));
    overlay.updateMask(desealedMask());
    water.updateDepths(state.h, hidden);

    const params = {
        rainIntensity: 50, // mm/h
        rainMinutes: 30,
        totalMinutes: 90,
        speed: 120, // simulated seconds per real second
        sewerCapacity: 15, // mm/h
        alpha: 0.7,
        running: false,
        showMax: false,
        brush: false,
        brushErase: false,
    };
    const solverParams = () => ({
        rainIntensity: params.rainIntensity,
        rainDuration: params.rainMinutes * 60,
        sewerCapacity: params.sewerCapacity,
        alpha: params.alpha,
    });

    let history = [];
    let reference;
    let lastSample = -Infinity;
    let lastPanelUpdate = 0;

    function record() {
        const s = stats(state);
        history.push(s);
        lastSample = state.time;
        return s;
    }

    function updatePanel() {
        const s = stats(state);
        const ref = reference ? sampleAt(reference, s.time) : undefined;
        // `better`: -1 if a lower value is an improvement, +1 if higher, 0 if
        // neither. Columns: current, reference (same simulated time), change.
        const row = (label, value, refValue, fmt, better) => {
            let cells = '';
            if (ref) {
                const pct = refValue > 0 ? Math.round(100 * (value - refValue) / refValue) : 0;
                let cls = '';
                if (better && pct !== 0) {
                    cls = Math.sign(pct) === better ? 'bp-ok' : 'bp-ko';
                }
                cells = `<td>${fmt(refValue)}</td><td class="${cls}">${pct > 0 ? '+' : ''}${pct} %</td>`;
            }
            return `<tr><th>${label}</th><td>${fmt(value)}</td>${cells}</tr>`;
        };
        const raining = s.time < params.rainMinutes * 60;
        status.textContent = `${fmtTime(s.time)} / ${fmtTime(params.totalMinutes * 60)} — `
            + `${raining ? `pluie ${params.rainIntensity} mm/h` : 'pluie terminée'}`
            + `${params.running ? '' : ' (pause)'}`;
        const cm = v => `${(v * 100).toFixed(0)} cm`;
        table.innerHTML = `${ref ? '<tr><th></th><td>actuel</td><td>réf.</td><td>écart</td></tr>' : ''}${
            row('Pluie tombée', s.rain, ref?.rain, fmtVolume, 0)}${
            row('En surface', s.stored, ref?.stored, fmtVolume, -1)}${
            row('Infiltré', s.infiltrated, ref?.infiltrated, fmtVolume, 1)}${
            row('Réseau', s.sewer, ref?.sewer, fmtVolume, -1)}${
            row('Sorti du quartier', s.outflow + s.sink, ref ? ref.outflow + ref.sink : undefined, fmtVolume, -1)}${
            row('Inondé (> 10 cm)', s.flooded, ref?.flooded, fmtArea, -1)}${
            row('Hauteur max', s.hMax, ref?.hMax, cm, -1)}
            <tr><th>Erreur de bilan</th><td>${(s.balanceError * 100).toExponential(1)} %</td></tr>`;
        drawChart(chart, history, reference, params.totalMinutes * 60);
    }

    function refreshWater() {
        water.updateDepths(params.showMax ? state.hMax : state.h, hidden);
        view.notifyChange();
    }

    function restart() {
        resetState(state);
        history = [];
        lastSample = -Infinity;
        record();
        refreshWater();
        updatePanel();
    }

    let lastFrame = performance.now();
    view.addFrameRequester(itowns.MAIN_LOOP_EVENTS.BEFORE_RENDER, () => {
        const now = performance.now();
        const realDt = Math.min(0.1, (now - lastFrame) / 1000);
        lastFrame = now;
        if (!params.running) {
            return;
        }
        const endTime = params.totalMinutes * 60;
        const target = Math.min(endTime, state.time + params.speed * realDt);
        const sp = solverParams();
        while (state.time < target - 1e-6 && performance.now() - now < FRAME_BUDGET_MS) {
            step(state, sp, target - state.time);
            if (state.time - lastSample >= SAMPLE_EVERY) {
                record();
            }
        }
        if (state.time >= endTime - 1e-6) {
            record();
            params.running = false;
            runController.updateDisplay();
        }
        refreshWater();
        if (now - lastPanelUpdate > 200 || !params.running) {
            lastPanelUpdate = now;
            updatePanel();
        }
    });

    // ----- Brush -----
    function paint(cells) {
        cells.forEach((k) => {
            const original = state.originalClass[k];
            if (params.brushErase) {
                state.landClass[k] = original;
            } else if (!classes[original].raise && !classes[original].sink) {
                // Buildings and water stay as they are.
                state.landClass[k] = DESEALED_CLASS;
            }
        });
        applyLandCover(state, classes);
        updateHidden();
        overlay.updateMask(desealedMask());
        updateDesealedArea();
        view.notifyChange();
    }
    const brushOptions = { enabled: false, radius: 6 };
    const brush = addBrush(view, grid, brushOptions, paint);

    // ----- GUI -----
    const folder = gui.addFolder('Inondation (casiers)');
    folder.open();
    const runController = folder.add(params, 'running').name('▶ Lancer / pause').onChange(() => {
        if (params.running && state.time >= params.totalMinutes * 60 - 1e-6) {
            restart();
        }
        lastFrame = performance.now();
        view.notifyChange();
    });
    folder.add({ restart }, 'restart').name('⟲ Relancer');
    folder.add({
        saveReference() {
            reference = history.slice();
            updatePanel();
        },
    }, 'saveReference').name('Mémoriser comme référence');
    folder.add({
        clearReference() {
            reference = undefined;
            updatePanel();
        },
    }, 'clearReference').name('Effacer la référence');

    const rain = folder.addFolder('Pluie et réseau');
    rain.add(params, 'rainIntensity', 5, 150, 5).name('Intensité (mm/h)');
    rain.add(params, 'rainMinutes', 5, 120, 5).name('Durée pluie (min)');
    rain.add(params, 'totalMinutes', 15, 240, 15).name('Durée simulée (min)');
    rain.add(params, 'sewerCapacity', 0, 60, 1).name('Réseau (mm/h)');
    rain.add(params, 'speed', 10, 600, 10).name('Vitesse (×)');
    rain.add(params, 'alpha', 0.2, 0.7, 0.05).name('α (pas de temps)');

    const display = folder.addFolder('Affichage');
    display.add(params, 'showMax').name('Hauteur max atteinte').onChange(refreshWater);
    display.add(water, 'visible').name('Lame d\'eau').onChange(() => view.notifyChange());
    display.add(outline, 'visible').name('Emprise').onChange(() => view.notifyChange());
    display.add(cosiaLayer, 'visible').name('CoSIA').onChange(() => view.notifyChange(cosiaLayer));

    const brushFolder = folder.addFolder('Désimperméabilisation');
    brushFolder.open();
    brushFolder.add(params, 'brush').name('Pinceau').onChange(v => brush.setEnabled(v));
    brushFolder.add(params, 'brushErase').name('Gomme');
    brushFolder.add(brushOptions, 'radius', 2, 30, 1).name('Rayon (m)');
    brushFolder.add({
        clear() {
            state.landClass.set(state.originalClass);
            paint([]);
        },
    }, 'clear').name('Tout effacer');
    const desealed = { area: '0 m²' };
    const desealedController = brushFolder.add(desealed, 'area').name('Surface désimp.');
    function updateDesealedArea() {
        let count = 0;
        state.landClass.forEach((c) => { if (c === DESEALED_CLASS) { count++; } });
        desealed.area = fmtArea(count * grid.dx * grid.dx);
        desealedController.updateDisplay();
    }

    // Parameters of the classes found in the area (and of the brush class).
    const classFolder = folder.addFolder('Paramètres du sol');
    classes.forEach((c, i) => {
        if (!counts.has(i) && i !== DESEALED_CLASS) {
            return;
        }
        const f = classFolder.addFolder(c.name);
        const onChange = () => applyLandCover(state, classes);
        f.add(c, 'n', 0.01, 0.15, 0.005).name('Manning n').onChange(onChange);
        f.add(c, 'infiltration', 0, 100, 1).name('Infiltration (mm/h)').onChange(onChange);
    });

    restart();
    // Runs the simulation up to `time` (s) without animation.
    function runTo(time) {
        const sp = solverParams();
        while (state.time < time - 1e-6) {
            step(state, sp, time - state.time);
            if (state.time - lastSample >= SAMPLE_EVERY) {
                record();
            }
        }
        refreshWater();
        updatePanel();
    }

    return { view, state, grid, params, restart, runTo, refreshWater, updatePanel };
}
