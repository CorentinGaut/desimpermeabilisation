// Storage-cell ("casier") flood model with the local inertial formulation of
// Bates, Horritt & Fewtrell (2010), "A simple inertial formulation of the
// shallow water equations for efficient two-dimensional flood inundation
// modelling", Journal of Hydrology 387, 33-45 (LISFLOOD-FP).
//
// The domain is a regular grid of square cells. Each cell stores a water depth
// h; flows q (m^2/s, per metre of face) are computed on the faces between two
// cells with the momentum equation without its advection term:
//
//   q(t+dt) = (q(t) - g h_flow dt d(h+z)/dx) / (1 + g dt n^2 |q(t)| / h_flow^(7/3))
//
// where h_flow = max(eta_i, eta_j) - max(z_i, z_j) is the depth of water that
// can flow between the two cells. Depths are then updated by continuity:
//
//   h(t+dt) = h(t) + dt (sum of inflows - sum of outflows) / dx + sources
//
// The time step follows the CFL-like condition of the paper,
//   dt = alpha dx / sqrt(g h_max),  alpha ~ 0.7.
//
// This module knows nothing about iTowns: it only needs, for each cell, a bed
// altitude, a Manning coefficient, an infiltration capacity and whether it is
// sealed. It can later be fed by any data model (e.g. voxels from LidarHD).

const G = 9.81;
const H_MIN = 1e-4; // m, below this no flow goes through a face
const MM_PER_HOUR = 1 / 1000 / 3600; // mm/h -> m/s

/**
 * @param {Object} grid - From loadGrid: nx, ny, dx, z (ground), landClass.
 * @param {Object[]} classes - Land classes (see landcover.js).
 */
export function createState(grid, classes) {
    const { nx, ny, dx } = grid;
    const size = nx * ny;
    const state = {
        nx,
        ny,
        dx,
        ground: grid.z,
        landClass: Uint8Array.from(grid.landClass),
        originalClass: Uint8Array.from(grid.landClass),
        z: new Float32Array(size), // bed: ground + obstacle height
        n: new Float32Array(size),
        infiltration: new Float32Array(size), // m/s
        impervious: new Uint8Array(size),
        sink: new Uint8Array(size),
        h: new Float64Array(size),
        hMax: new Float32Array(size), // highest depth reached in each cell
        // qx[j * (nx + 1) + i]: face between cells (i - 1, j) and (i, j),
        // positive eastward. i = 0 and i = nx are the domain borders.
        qx: new Float64Array((nx + 1) * ny),
        // qy[j * nx + i]: face between cells (i, j - 1) and (i, j), positive
        // southward (rows go from north to south).
        qy: new Float64Array(nx * (ny + 1)),
        time: 0,
        dt: 0,
        volumes: { rain: 0, infiltrated: 0, sewer: 0, outflow: 0, sink: 0 },
    };
    applyLandCover(state, classes);
    return state;
}

/** (Re)computes the per-cell parameters from the land classes. */
export function applyLandCover(state, classes) {
    for (let k = 0; k < state.landClass.length; k++) {
        const c = classes[state.landClass[k]];
        state.z[k] = state.ground[k] + (c.raise || 0);
        state.n[k] = c.n;
        state.infiltration[k] = c.infiltration * MM_PER_HOUR;
        state.impervious[k] = c.impervious ? 1 : 0;
        state.sink[k] = c.sink ? 1 : 0;
    }
}

export function resetState(state) {
    state.h.fill(0);
    state.hMax.fill(0);
    state.qx.fill(0);
    state.qy.fill(0);
    state.time = 0;
    state.dt = 0;
    Object.keys(state.volumes).forEach((key) => { state.volumes[key] = 0; });
}

// Inertial flow through one face (eq. 11 of the paper).
function faceFlow(q, h0, z0, h1, z1, n, dt, dx) {
    const eta0 = z0 + h0;
    const eta1 = z1 + h1;
    const hFlow = Math.max(eta0, eta1) - Math.max(z0, z1);
    if (hFlow <= H_MIN) {
        return 0;
    }
    q = (q - G * hFlow * dt * (eta1 - eta0) / dx)
        / (1 + G * dt * n * n * Math.abs(q) / hFlow ** (7 / 3));
    // A cell has up to four outflowing faces: never let one face take more
    // than a quarter of the water of the upstream cell, so depths stay >= 0
    // and mass is conserved exactly.
    const limit = (q > 0 ? h0 : h1) * dx / (4 * dt);
    return Math.max(-limit, Math.min(limit, q));
}

// Free outflow through a border face: normal-depth flow down the slope of the
// ground, extrapolated outwards. No flow if the ground rises outwards.
function borderOutflow(h, zEdge, zInner, n, dt, dx) {
    const slope = (zInner - zEdge) / dx;
    if (h <= H_MIN || slope <= 0) {
        return 0;
    }
    const q = h ** (5 / 3) * Math.sqrt(slope) / n;
    return Math.min(q, h * dx / (4 * dt));
}

/**
 * Advances the simulation by one adaptive time step, at most `maxDt` seconds.
 *
 * @param {Object} state
 * @param {Object} params
 * @param {number} params.rainIntensity - mm/h.
 * @param {number} params.rainDuration - s.
 * @param {number} params.sewerCapacity - mm/h removed on sealed cells.
 * @param {number} params.alpha - Time step coefficient (0.2 - 0.7).
 * @param {number} maxDt - s.
 * @returns {number} the time step taken (s).
 */
export function step(state, params, maxDt) {
    const { nx, ny, dx, z, n, h, qx, qy } = state;
    const size = nx * ny;
    const area = dx * dx;

    let hMax = 0;
    for (let k = 0; k < size; k++) {
        if (h[k] > hMax) { hMax = h[k]; }
    }
    let dt = hMax > H_MIN ? params.alpha * dx / Math.sqrt(G * hMax) : 10;
    dt = Math.min(dt, 10, maxDt);
    // Do not step over the end of the rain.
    if (state.time < params.rainDuration && state.time + dt > params.rainDuration) {
        dt = params.rainDuration - state.time;
    }
    if (dt <= 0) {
        return 0;
    }

    // 1. Flows through the faces.
    for (let j = 0; j < ny; j++) {
        const row = j * nx;
        const faceRow = j * (nx + 1);
        for (let i = 1; i < nx; i++) {
            const k0 = row + i - 1;
            const k1 = k0 + 1;
            qx[faceRow + i] = faceFlow(qx[faceRow + i], h[k0], z[k0], h[k1], z[k1],
                0.5 * (n[k0] + n[k1]), dt, dx);
        }
        // West and east borders (outflow is negative on the west side).
        qx[faceRow] = -borderOutflow(h[row], z[row], z[row + 1], n[row], dt, dx);
        const kEast = row + nx - 1;
        qx[faceRow + nx] = borderOutflow(h[kEast], z[kEast], z[kEast - 1], n[kEast], dt, dx);
    }
    for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const k0 = (j - 1) * nx + i;
            const k1 = k0 + nx;
            qy[j * nx + i] = faceFlow(qy[j * nx + i], h[k0], z[k0], h[k1], z[k1],
                0.5 * (n[k0] + n[k1]), dt, dx);
        }
    }
    for (let i = 0; i < nx; i++) {
        // North (outflow negative) and south borders.
        qy[i] = -borderOutflow(h[i], z[i], z[i + nx], n[i], dt, dx);
        const kSouth = (ny - 1) * nx + i;
        qy[ny * nx + i] = borderOutflow(h[kSouth], z[kSouth], z[kSouth - nx], n[kSouth], dt, dx);
    }

    // 2. Continuity, sources and losses.
    const raining = state.time < params.rainDuration;
    const rain = raining ? params.rainIntensity * MM_PER_HOUR * dt : 0;
    const sewer = params.sewerCapacity * MM_PER_HOUR * dt;
    const v = state.volumes;
    let outflow = 0;
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i;
            const fx = j * (nx + 1) + i;
            const fy = j * nx + i;
            const net = qx[fx] - qx[fx + 1] + qy[fy] - qy[fy + nx];
            let depth = h[k] + dt * net / dx + rain;
            if (depth < 0) { depth = 0; } // round-off only, see faceFlow

            const infiltrated = Math.min(depth, state.infiltration[k] * dt);
            depth -= infiltrated;
            v.infiltrated += infiltrated * area;
            if (state.impervious[k] && sewer > 0) {
                const drained = Math.min(depth, sewer);
                depth -= drained;
                v.sewer += drained * area;
            }
            if (state.sink[k]) {
                v.sink += depth * area;
                depth = 0;
            }
            h[k] = depth;
            if (depth > state.hMax[k]) { state.hMax[k] = depth; }
        }
    }
    for (let j = 0; j < ny; j++) {
        outflow += -qx[j * (nx + 1)] + qx[j * (nx + 1) + nx];
    }
    for (let i = 0; i < nx; i++) {
        outflow += -qy[i] + qy[ny * nx + i];
    }
    v.outflow += outflow * dx * dt;
    v.rain += rain * area * size;

    state.time += dt;
    state.dt = dt;
    return dt;
}

/** Summary of the current water state. */
export function stats(state, floodDepth = 0.1) {
    const area = state.dx * state.dx;
    let stored = 0;
    let flooded = 0;
    let hMax = 0;
    let wetCells = 0;
    for (let k = 0; k < state.h.length; k++) {
        const d = state.h[k];
        stored += d * area;
        if (d > floodDepth) { flooded += area; }
        if (d > 0.01) { wetCells++; }
        if (d > hMax) { hMax = d; }
    }
    const v = state.volumes;
    const balance = v.rain - stored - v.infiltrated - v.sewer - v.outflow - v.sink;
    return {
        time: state.time,
        stored,
        flooded,
        wetArea: wetCells * area,
        hMax,
        ...v,
        balanceError: v.rain > 0 ? Math.abs(balance) / v.rain : 0,
    };
}
