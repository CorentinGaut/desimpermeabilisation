import * as itowns from 'itowns';
import * as THREE from 'three';

// Water depth colour ramp: [depth (m), r, g, b, alpha]. Kept in sync with the
// legend of the flood panel (floodUI.js).
export const DEPTH_RAMP = [
    [0.01, 170, 220, 255, 0.45],
    [0.05, 90, 175, 240, 0.65],
    [0.1, 40, 130, 225, 0.75],
    [0.3, 20, 75, 185, 0.85],
    [0.5, 10, 35, 120, 0.9],
];
export const MIN_VISIBLE_DEPTH = DEPTH_RAMP[0][0];

function depthColor(d, out, o) {
    if (d < MIN_VISIBLE_DEPTH) {
        out[o + 3] = 0;
        return;
    }
    let a = DEPTH_RAMP[DEPTH_RAMP.length - 1];
    let b = a;
    for (let s = 1; s < DEPTH_RAMP.length; s++) {
        if (d < DEPTH_RAMP[s][0]) {
            a = DEPTH_RAMP[s - 1];
            b = DEPTH_RAMP[s];
            break;
        }
    }
    const t = b === a ? 0 : (d - a[0]) / (b[0] - a[0]);
    out[o] = (a[1] + t * (b[1] - a[1])) / 255;
    out[o + 1] = (a[2] + t * (b[2] - a[2])) / 255;
    out[o + 2] = (a[3] + t * (b[3] - a[3])) / 255;
    out[o + 3] = a[4] + t * (b[4] - a[4]);
}

/**
 * Geocentric frame of the grid: for each cell centre, its position on the
 * ground and its local "up" vector, relative to the centre of the area (to
 * keep float32 precision far from the Earth's centre).
 */
export function createGridFrame(grid) {
    const { nx, ny, dx, xmin, ymax, z } = grid;
    const base = new Float32Array(nx * ny * 3);
    const up = new Float32Array(nx * ny * 3);
    const mid = Math.floor(ny / 2) * nx + Math.floor(nx / 2);
    const origin = new itowns.Coordinates('EPSG:2154',
        xmin + (Math.floor(nx / 2) + 0.5) * dx, ymax - (Math.floor(ny / 2) + 0.5) * dx, z[mid])
        .as('EPSG:4978').toVector3();
    const c = new itowns.Coordinates('EPSG:2154', 0, 0, 0);
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i;
            const x = xmin + (i + 0.5) * dx;
            const y = ymax - (j + 0.5) * dx;
            c.setFromValues(x, y, z[k]);
            c.as('EPSG:4978').toVector3(p0);
            c.setFromValues(x, y, z[k] + 1);
            c.as('EPSG:4978').toVector3(p1);
            p1.sub(p0);
            p0.sub(origin);
            p0.toArray(base, k * 3);
            p1.toArray(up, k * 3);
        }
    }
    return { nx, ny, origin, base, up };
}

function gridIndices(nx, ny) {
    const indices = [];
    for (let j = 0; j < ny - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
            const k = j * nx + i;
            indices.push(k, k + nx, k + 1, k + 1, k + nx, k + nx + 1);
        }
    }
    return indices;
}

// A grid mesh draped over the ground, one vertex per cell, coloured per vertex
// with transparency.
function createDrapedMesh(frame, name, renderOrder) {
    const { nx, ny } = frame;
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array(frame.base), 3);
    position.setUsage(THREE.DynamicDrawUsage);
    const color = new THREE.BufferAttribute(new Float32Array(nx * ny * 4), 4);
    color.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', position);
    geometry.setAttribute('color', color);
    geometry.setIndex(gridIndices(nx, ny));
    geometry.computeBoundingSphere();
    // The sphere grows with the water; keep it generous to avoid culling.
    geometry.boundingSphere.radius += 50;

    const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.position.copy(frame.origin);
    mesh.renderOrder = renderOrder;
    mesh.updateMatrixWorld(true);
    return mesh;
}

/** Water surface, updated from the depths of the simulation. */
export function createWaterMesh(frame) {
    const mesh = createDrapedMesh(frame, 'flood water', 10);
    const { base, up } = frame;
    const positions = mesh.geometry.attributes.position.array;
    const colors = mesh.geometry.attributes.color.array;

    /**
     * @param {ArrayLike<number>} depth - Water depth per cell (m).
     * @param {Uint8Array} hidden - Cells where no water is drawn (buildings).
     */
    mesh.updateDepths = (depth, hidden) => {
        for (let k = 0; k < depth.length; k++) {
            const d = hidden[k] ? 0 : depth[k];
            // Dry cells sink a little under the ground so the water edge
            // meets the terrain instead of floating above it.
            const lift = d >= MIN_VISIBLE_DEPTH ? d + 0.03 : -0.3;
            const p = k * 3;
            positions[p] = base[p] + up[p] * lift;
            positions[p + 1] = base[p + 1] + up[p + 1] * lift;
            positions[p + 2] = base[p + 2] + up[p + 2] * lift;
            depthColor(d, colors, k * 4);
        }
        mesh.geometry.attributes.position.needsUpdate = true;
        mesh.geometry.attributes.color.needsUpdate = true;
    };
    return mesh;
}

/** Overlay of the de-sealed cells (brush), slightly above the ground. */
export function createOverlayMesh(frame, rgba) {
    const mesh = createDrapedMesh(frame, 'desealed cells', 9);
    const { base, up } = frame;
    const positions = mesh.geometry.attributes.position.array;
    for (let p = 0; p < positions.length; p++) {
        positions[p] = base[p] + up[p] * 0.05;
    }
    const colors = mesh.geometry.attributes.color.array;
    mesh.updateMask = (mask) => {
        for (let k = 0; k < mask.length; k++) {
            colors[k * 4] = rgba[0];
            colors[k * 4 + 1] = rgba[1];
            colors[k * 4 + 2] = rgba[2];
            colors[k * 4 + 3] = mask[k] ? rgba[3] : 0;
        }
        mesh.geometry.attributes.position.needsUpdate = true;
        mesh.geometry.attributes.color.needsUpdate = true;
    };
    return mesh;
}

/** Outline of the simulated area, along the outer cell centres. */
export function createOutline(frame) {
    const { nx, ny, base, up, origin } = frame;
    const ring = [];
    for (let i = 0; i < nx; i++) { ring.push(i); }
    for (let j = 1; j < ny; j++) { ring.push(j * nx + nx - 1); }
    for (let i = nx - 2; i >= 0; i--) { ring.push((ny - 1) * nx + i); }
    for (let j = ny - 2; j > 0; j--) { ring.push(j * nx); }
    const positions = new Float32Array(ring.length * 3);
    ring.forEach((k, r) => {
        for (let a = 0; a < 3; a++) {
            positions[r * 3 + a] = base[k * 3 + a] + up[k * 3 + a] * 1.5;
        }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const line = new THREE.LineLoop(geometry, new THREE.LineBasicMaterial({ color: 0xffd400 }));
    line.name = 'flood area';
    line.position.copy(origin);
    line.updateMatrixWorld(true);
    return line;
}
