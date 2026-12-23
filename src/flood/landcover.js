// Land cover classes of IGN CoSIA (Couverture du sol par IA) and the
// hydraulic parameters given to each class.
//
// The WMS renders CoSIA with one colour per class. The first six colours were
// measured on the WMS output over Lyon; the other ones are rare in the city
// and only approximate the CoSIA legend (a wrong one only affects a handful of
// cells). PNG resampling blends colours along class borders, so each pixel is
// given the class of the nearest colour.
//
// n: Manning roughness (s/m^1/3).
// infiltration: constant infiltration capacity (mm/h).
// impervious: cells drained by the sewer network.
// raise: metres added to the ground (buildings are obstacles; the rain that
//        falls on roofs runs off to the street).

export const DESEALED = 'Désimperméabilisé';

export const LAND_CLASSES = [
    { name: 'Bâtiment', color: [206, 112, 121], n: 0.015, infiltration: 0, impervious: true, raise: 10 },
    { name: 'Zone imperméable', color: [166, 170, 183], n: 0.015, infiltration: 0, impervious: true },
    { name: 'Zone perméable', color: [152, 119, 82], n: 0.03, infiltration: 10 },
    { name: 'Feuillu', color: [76, 145, 41], n: 0.06, infiltration: 25 },
    { name: 'Pelouse', color: [140, 215, 106], n: 0.04, infiltration: 15 },
    { name: "Surface d'eau", color: [51, 117, 161], n: 0.03, infiltration: 0, sink: true },
    { name: 'Conifère', color: [33, 110, 46], n: 0.06, infiltration: 25 },
    { name: 'Sol nu', color: [187, 176, 150], n: 0.03, infiltration: 10 },
    { name: 'Broussaille', color: [181, 195, 53], n: 0.06, infiltration: 20 },
    { name: 'Culture', color: [222, 207, 85], n: 0.05, infiltration: 15 },
    { name: 'Piscine', color: [98, 208, 255], n: 0.015, infiltration: 0, impervious: true },
    { name: 'Serre', color: [185, 226, 212], n: 0.015, infiltration: 0, impervious: true },
    // Cells turned into open ground with the brush.
    { name: DESEALED, color: [46, 204, 113], n: 0.04, infiltration: 30, brushOnly: true },
];

export const DESEALED_CLASS = LAND_CLASSES.findIndex(c => c.name === DESEALED);

/**
 * Index in LAND_CLASSES of the class whose colour is nearest to (r, g, b).
 */
export function classifyColor(r, g, b) {
    let best = 1;
    let bestDistance = Infinity;
    LAND_CLASSES.forEach((c, i) => {
        if (c.brushOnly) {
            return;
        }
        const d = (c.color[0] - r) ** 2 + (c.color[1] - g) ** 2 + (c.color[2] - b) ** 2;
        if (d < bestDistance) {
            bestDistance = d;
            best = i;
        }
    });
    return best;
}
