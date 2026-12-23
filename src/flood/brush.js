import * as itowns from 'itowns';

const geocentric = new itowns.Coordinates('EPSG:4978', 0, 0, 0);
const lambert = new itowns.Coordinates('EPSG:2154', 0, 0, 0);

/**
 * De-sealing brush. While `options.enabled` is true, a left click or drag on
 * the terrain calls `onPaint(cells)` with the indices of the grid cells under
 * the brush, and the camera does not move (the event is stopped before it
 * reaches the globe controls).
 *
 * @param {itowns.View} view
 * @param {Object} grid - nx, ny, dx, xmin, ymax.
 * @param {Object} options - enabled, radius (m); read on every event.
 * @param {Function} onPaint - Called with an array of cell indices.
 */
export function addBrush(view, grid, options, onPaint) {
    const { nx, ny, dx, xmin, ymax } = grid;
    let painting = false;

    function cellsUnder(event) {
        const position = view.getPickingPositionFromDepth(view.eventToViewCoords(event).clone());
        if (!position) {
            return [];
        }
        geocentric.setFromValues(position.x, position.y, position.z);
        geocentric.as('EPSG:2154', lambert);
        const ci = (lambert.x - xmin) / dx - 0.5;
        const cj = (ymax - lambert.y) / dx - 0.5;
        const r = options.radius / dx;
        const cells = [];
        for (let j = Math.max(0, Math.floor(cj - r)); j <= Math.min(ny - 1, Math.ceil(cj + r)); j++) {
            for (let i = Math.max(0, Math.floor(ci - r)); i <= Math.min(nx - 1, Math.ceil(ci + r)); i++) {
                if ((i - ci) ** 2 + (j - cj) ** 2 <= r * r) {
                    cells.push(j * nx + i);
                }
            }
        }
        return cells;
    }

    function paint(event) {
        const cells = cellsUnder(event);
        if (cells.length) {
            onPaint(cells);
        }
    }

    const element = view.domElement;
    element.addEventListener('pointerdown', (event) => {
        if (!options.enabled || event.button !== 0) {
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        painting = true;
        paint(event);
    }, { capture: true });
    element.addEventListener('pointermove', (event) => {
        if (painting) {
            event.stopPropagation();
            paint(event);
        }
    }, { capture: true });
    window.addEventListener('pointerup', () => { painting = false; });
    element.style.cursor = '';
    return {
        setEnabled(enabled) {
            options.enabled = enabled;
            element.style.cursor = enabled ? 'crosshair' : '';
        },
    };
}
