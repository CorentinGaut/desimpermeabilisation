import * as itowns from 'itowns';
import { classifyColor, LAND_CLASSES } from './landcover.js';

// Lambert-93: metric, so the storage cells are true squares.
itowns.CRS.defs('EPSG:2154',
    '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 '
    + '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs');

const WMS_URL = 'https://data.geopf.fr/wms-r';
const WFS_URL = 'https://data.geopf.fr/wfs/ows';
const DEM_LAYER = 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES';
export const COSIA_LAYER = 'IGNF_COSIA_2021-2023';

function getMapUrl(layer, bbox, nx, ny, format) {
    const params = new URLSearchParams({
        SERVICE: 'WMS',
        VERSION: '1.3.0',
        REQUEST: 'GetMap',
        LAYERS: layer,
        STYLES: '',
        CRS: 'EPSG:2154',
        // EPSG:2154 axis order is easting, northing.
        BBOX: bbox.join(','),
        WIDTH: nx,
        HEIGHT: ny,
        FORMAT: format,
    });
    return `${WMS_URL}?${params}`;
}

async function fetchDem(bbox, nx, ny) {
    const response = await fetch(getMapUrl(DEM_LAYER, bbox, nx, ny, 'image/x-bil;bits=32'));
    if (!response.ok) {
        throw new Error(`MNT : HTTP ${response.status}`);
    }
    const buffer = await response.arrayBuffer();
    const view = new DataView(buffer);
    const z = new Float32Array(nx * ny);
    let sum = 0;
    let count = 0;
    for (let k = 0; k < nx * ny; k++) {
        const v = view.getFloat32(k * 4, true);
        if (v > -1000) {
            z[k] = v;
            sum += v;
            count++;
        } else {
            z[k] = NaN;
        }
    }
    // No-data pixels (rare) get the mean altitude.
    const mean = count ? sum / count : 0;
    for (let k = 0; k < z.length; k++) {
        if (Number.isNaN(z[k])) {
            z[k] = mean;
        }
    }
    return z;
}

async function fetchLandCover(bbox, nx, ny) {
    const response = await fetch(getMapUrl(COSIA_LAYER, bbox, nx, ny, 'image/png'));
    if (!response.ok) {
        throw new Error(`CoSIA : HTTP ${response.status}`);
    }
    const bitmap = await createImageBitmap(await response.blob(), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
    });
    const canvas = document.createElement('canvas');
    canvas.width = nx;
    canvas.height = ny;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, nx, ny).data;
    const landClass = new Uint8Array(nx * ny);
    const fallback = LAND_CLASSES.findIndex(c => c.name === 'Zone imperméable');
    for (let k = 0; k < nx * ny; k++) {
        const p = k * 4;
        landClass[k] = pixels[p + 3] < 128 ? fallback : classifyColor(pixels[p], pixels[p + 1], pixels[p + 2]);
    }
    return landClass;
}

/**
 * Footprints of the BD TOPO buildings (the ones drawn by the WFS layer),
 * rasterised on the grid: 1 where a building covers the cell centre.
 * Holes (courtyards) stay open thanks to the even-odd fill rule.
 */
async function fetchBuildingMask(bbox, nx, ny, dx) {
    const params = new URLSearchParams({
        SERVICE: 'WFS',
        VERSION: '2.0.0',
        REQUEST: 'GetFeature',
        TYPENAMES: 'BDTOPO_V3:batiment',
        SRSNAME: 'EPSG:2154',
        BBOX: `${bbox.join(',')},urn:ogc:def:crs:EPSG::2154`,
        OUTPUTFORMAT: 'application/json',
        COUNT: 10000,
    });
    const response = await fetch(`${WFS_URL}?${params}`);
    if (!response.ok) {
        throw new Error(`BD TOPO : HTTP ${response.status}`);
    }
    const { features } = await response.json();
    const canvas = document.createElement('canvas');
    canvas.width = nx;
    canvas.height = ny;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    const [xmin, , , ymax] = bbox;
    features.forEach(({ geometry }) => {
        if (!geometry) { return; }
        const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
        ctx.beginPath();
        polygons.forEach(rings => rings.forEach((ring) => {
            ring.forEach(([x, y], i) => {
                const px = (x - xmin) / dx;
                const py = (ymax - y) / dx;
                if (i) { ctx.lineTo(px, py); } else { ctx.moveTo(px, py); }
            });
            ctx.closePath();
        }));
        ctx.fill('evenodd');
    });
    const pixels = ctx.getImageData(0, 0, nx, ny).data;
    const mask = new Uint8Array(nx * ny);
    for (let k = 0; k < nx * ny; k++) {
        mask[k] = pixels[k * 4 + 3] >= 128 ? 1 : 0;
    }
    return { mask, count: features.length };
}

/**
 * Loads the storage-cell grid of a square area: ground altitude (IGN RGE
 * ALTI), land cover (IGN CoSIA) and building footprints (IGN BD TOPO), one
 * value per cell.
 *
 * Cells are stored row by row from north to south: cell (i, j) is at index
 * j * nx + i, its centre at (xmin + (i + 0.5) dx, ymax - (j + 0.5) dx).
 *
 * @param {Object} options
 * @param {number} options.lon - Centre longitude (EPSG:4326).
 * @param {number} options.lat - Centre latitude (EPSG:4326).
 * @param {number} options.size - Side of the area (m).
 * @param {number} options.dx - Cell size (m).
 */
export async function loadGrid({ lon, lat, size, dx }) {
    const center = new itowns.Coordinates('EPSG:4326', lon, lat, 0).as('EPSG:2154');
    const nx = Math.round(size / dx);
    const ny = nx;
    const xmin = Math.round(center.x - size / 2);
    const ymax = Math.round(center.y + size / 2);
    const bbox = [xmin, ymax - ny * dx, xmin + nx * dx, ymax];

    const [z, landClass, buildings] = await Promise.all([
        fetchDem(bbox, nx, ny),
        fetchLandCover(bbox, nx, ny),
        fetchBuildingMask(bbox, nx, ny, dx),
    ]);

    // Obstacles are the BD TOPO buildings. What CoSIA sees as a roof
    // elsewhere (canopies, overhangs, station platforms) is sealed ground that
    // water can flow under.
    const building = LAND_CLASSES.findIndex(c => c.name === 'Bâtiment');
    const sealed = LAND_CLASSES.findIndex(c => c.name === 'Zone imperméable');
    for (let k = 0; k < landClass.length; k++) {
        if (buildings.mask[k]) {
            landClass[k] = building;
        } else if (landClass[k] === building) {
            landClass[k] = sealed;
        }
    }

    return { nx, ny, dx, xmin, ymax, bbox, z, landClass, buildingCount: buildings.count };
}
