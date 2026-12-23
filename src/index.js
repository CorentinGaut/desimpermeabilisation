import * as itowns from 'itowns';
import GuiTools from 'itowns-gui-tools';
import * as itownsDebug from 'itowns-debug';
import * as THREE from 'three';
import { addFloodSimulation } from './flood/floodUI.js';

// Get our `<div id="viewerId">` element. When creating a `View`, a canvas will
// be appended to this element.
const viewerDiv = document.getElementById('viewerDiv');

// Initial camera: Lyon (Part-Dieu), seen from the west. The target is given at
// ground altitude so the camera does not jump when the terrain loads.
const placement = {
    coord: new itowns.Coordinates('EPSG:4326', 4.8575, 45.7608, 170),
    range: 1300,
    tilt: 35,
    heading: 70,
};

// Create an empty Globe View
const view = new itowns.GlobeView(viewerDiv, placement);

// Debug UI: dat.gui layer panel + tile debug overlay
const menuGlobe = new GuiTools('menuDiv', view);

// Orthophotos (IGN Géoplateforme WMTS)
const imageryLayer = new itowns.ColorLayer('imagery', {
    source: new itowns.WMTSSource({
        url: 'https://data.geopf.fr/wmts',
        crs: 'EPSG:3857',
        format: 'image/jpeg',
        name: 'ORTHOIMAGERY.ORTHOPHOTOS',
        tileMatrixSet: 'PM',
    }),
});
view.addLayer(imageryLayer).then(menuGlobe.addLayerGUI.bind(menuGlobe));

// Two elevation layers: they deform the globe geometry to represent terrain.
function addElevationLayerFromConfig(config) {
    config.source = new itowns.WMTSSource(config.source);
    const layer = new itowns.ElevationLayer(config.id, config);
    view.addLayer(layer);
}
itowns.Fetcher.json('./layers/JSONLayers/IGN_MNT_HIGHRES.json').then(addElevationLayerFromConfig);
itowns.Fetcher.json('./layers/JSONLayers/WORLD_DTM.json').then(addElevationLayerFromConfig);

// ---------------------------------------------------------------------------
// Buildings (BD TOPO, IGN WFS)
// ---------------------------------------------------------------------------

function colorBuildings(properties) {
    if (properties.usage_1 === 'Résidentiel') {
        return '#FDFDFF';
    } else if (properties.usage_1 === 'Annexe') {
        return '#C6C5B9';
    } else if (properties.usage_1 === 'Commercial et services') {
        return '#62929E';
    } else if (properties.usage_1 === 'Religieux') {
        return '#393D3F';
    } else if (properties.usage_1 === 'Sportif') {
        return '#546A7B';
    }
    return '#555555';
}

function altitudeBuildings(properties) {
    return properties.altitude_minimale_sol;
}

function extrudeBuildings(properties) {
    return properties.hauteur;
}

function acceptFeature(properties) {
    return !!properties.hauteur;
}

// Buildings "grow" from the ground when they are loaded.
let meshes = [];
view.addFrameRequester(itowns.MAIN_LOOP_EVENTS.BEFORE_RENDER, () => {
    if (meshes.length) {
        view.notifyChange();
    }
    meshes.forEach((mesh) => {
        mesh.scale.z = Math.min(1.0, mesh.scale.z + 0.1);
        mesh.updateMatrixWorld();
    });
    meshes = meshes.filter(m => m.scale.z < 1);
});

// Distance culling for feature layers. A FeatureGeometryLayer loads data on
// every visible tile whose level equals zoom.min; with a grazing camera those
// tiles extend to the horizon, so thousands of far features get fetched,
// meshed and drawn. This wraps layer.update so tiles farther than
// `layer.maxDistance` neither load nor display their features.
const tileCenter = new THREE.Vector3();
function limitFeatureDistance(layer, maxDistance) {
    const originalUpdate = layer.update;
    layer.maxDistance = maxDistance;
    layer.update = function updateWithinDistance(context, l, node) {
        if (node.parent && node.boundingSphere) {
            tileCenter.copy(node.boundingSphere.center).applyMatrix4(node.matrixWorld);
            const distance = context.camera.camera3D.position.distanceTo(tileCenter) - node.boundingSphere.radius;
            if (distance > layer.maxDistance) {
                return;
            }
        }
        return originalUpdate.call(this, context, l, node);
    };
}

const lyonExtent = {
    west: 4.568,
    east: 5.18,
    south: 45.437,
    north: 46.03,
};

const wfsBuildingSource = new itowns.WFSSource({
    url: 'https://data.geopf.fr/wfs/ows?',
    version: '2.0.0',
    typeName: 'BDTOPO_V3:batiment',
    crs: 'EPSG:4326',
    ipr: 'IGN',
    format: 'application/json',
    extent: lyonExtent,
});

const wfsBuildingLayer = new itowns.FeatureGeometryLayer('WFS Building', {
    batchId: (property, featureId) => featureId,
    onMeshCreated: (mesh) => {
        mesh.children.forEach((c) => {
            c.scale.z = 0.01;
            meshes.push(c);
        });
    },
    filter: acceptFeature,
    source: wfsBuildingSource,
    zoom: { min: 14 },
    style: {
        fill: {
            color: colorBuildings,
            base_altitude: altitudeBuildings,
            extrusion_height: extrudeBuildings,
        },
    },
});

limitFeatureDistance(wfsBuildingLayer, 2500);
menuGlobe.gui.add(wfsBuildingLayer, 'maxDistance', 200, 8000, 100)
    .name(`${wfsBuildingLayer.id} max dist (m)`)
    .onChange(() => view.notifyChange(view.tileLayer));

view.addLayer(wfsBuildingLayer)
    .then(layer => itownsDebug.GeometryDebug.createGeometryDebugUI(menuGlobe.gui, view, layer));

// Flood simulation on Part-Dieu: storage cells (LISFLOOD-FP, Bates et al.
// 2010) on the IGN DEM, infiltration from CoSIA land cover, de-sealing brush.
// Exposed in the console (window.flood) to inspect the simulation state.
addFloodSimulation(view, menuGlobe.gui).then((flood) => { window.flood = flood; });

itownsDebug.createTileDebugUI(menuGlobe.gui, view);
