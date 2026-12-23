# Désimperméabilisation — simulation d'inondation (POC)

Preuve de concept du projet **IA.rbre**, volet désimperméabilisation des sols.

On simule le ruissellement d'une pluie sur un quartier de Lyon (Part-Dieu,
400 × 400 m) avec un **modèle à casiers** (méthode de Bates et al., 2010,
celle de LISFLOOD-FP). On mesure ensuite l'effet d'une désimperméabilisation
peinte directement dans une vue 3D [iTowns][itowns].

La vue reprend la base de la visualisation 3-30-300
([VCityTeam/itowns-accessibility][accessibility]) : orthophotos, relief IGN,
bâtiments BD TOPO en WFS et caméra centrée sur la Part-Dieu.

> **Périmètre.** À terme, un workflow construira à partir du LidarHD un modèle
> de données voxel avec une couche de sous-sol, qui alimentera le modèle à
> casiers et l'optimisation de la désimperméabilisation. Ce modèle de données
> **n'est pas** dans ce POC : la grille est construite directement à partir
> des services IGN (voir [Évolutions](#évolutions-prévues)).

## Sommaire

- [Démarrage rapide](#démarrage-rapide)
- [Utilisation](#utilisation)
- [Méthode : le modèle à casiers](#méthode--le-modèle-à-casiers)
- [Données](#données)
- [Paramètres](#paramètres)
- [Architecture du code](#architecture-du-code)
- [Validation](#validation)
- [Limites](#limites)
- [Évolutions prévues](#évolutions-prévues)
- [Déploiement](#déploiement)
- [Références](#références)

## Démarrage rapide

```sh
npm install
npm start            # serveur de dev : http://localhost:8080
```

| Commande | Effet |
| --- | --- |
| `npm start` | serveur de développement avec rechargement à chaud |
| `npm run build` | bundle de production dans `dist/` |
| `npm run build-dev` | bundle de développement |
| `npm run start-prod` | serveur avec le bundle de production |

Au chargement, la page récupère le MNT, CoSIA et la BD TOPO sur la zone
(quelques secondes). Le panneau en haut à droite affiche « Chargement… »
pendant ce temps.

## Utilisation

### Lancer une simulation

Dans le menu de gauche, dossier **Inondation (casiers)** :

1. **▶ Lancer / pause** démarre la pluie. Par défaut : 50 mm/h pendant
   30 min, sur 90 min simulées. Une nouvelle pression en fin de simulation la
   relance depuis le début.
2. **⟲ Relancer** remet l'eau à zéro, en gardant les surfaces peintes.

Le panneau en haut à droite affiche :

- le temps simulé et l'état de la pluie ;
- le bilan de masse : pluie tombée, eau en surface, infiltré, évacué par le
  réseau, sorti du quartier, et l'erreur de bilan ;
- la surface inondée à plus de 10 cm et la hauteur d'eau maximale ;
- la courbe du volume d'eau en surface au cours du temps ;
- la légende des hauteurs d'eau (de 1 cm à 50 cm et plus).

### Comparer des scénarios de désimperméabilisation

1. Lancer une simulation sur l'état actuel jusqu'au bout.
2. Cliquer **Mémoriser comme référence** : l'historique de la simulation est
   gardé (un point par minute simulée).
3. Dans **Désimperméabilisation**, cocher **Pinceau** puis cliquer-glisser sur
   le quartier. La caméra ne bouge pas tant que le pinceau est actif. Les
   casiers peints passent en « Désimperméabilisé » (pleine terre) et
   s'affichent en vert.
   - **Gomme** : rend aux casiers leur occupation du sol d'origine.
   - **Rayon (m)** : taille du pinceau (2 à 30 m).
   - **Tout effacer** : annule toute la désimperméabilisation.
   - **Surface désimp.** : surface totale peinte.
   - Les bâtiments et les surfaces en eau ne peuvent pas être peints.
4. **⟲ Relancer** puis **▶ Lancer** : le panneau affiche trois colonnes
   (actuel, référence au même instant simulé, écart en %). Les écarts sont en
   vert quand ils sont favorables (moins d'eau en surface, plus
   d'infiltration…) et en rouge sinon. La courbe de référence s'affiche en
   pointillés.

Exemple obtenu (pluie de 50 mm/h pendant 30 min, état à 1 h, réseau à
15 mm/h, 3,5 ha désimperméabilisés à l'ouest de la gare) :

| | Référence | Désimperméabilisé | Écart |
| --- | --- | --- | --- |
| Eau en surface | 2 211 m³ | 1 897 m³ | −14 % |
| Infiltré | 176 m³ | 825 m³ | +368 % |
| Débit envoyé au réseau | 1 363 m³ | 1 046 m³ | −23 % |
| Surface inondée > 10 cm | 5 952 m² | 4 680 m² | −21 % |

### Affichage

Dossier **Affichage** :

- **Hauteur max atteinte** : affiche la hauteur maximale atteinte dans chaque
  casier depuis le début, au lieu de la hauteur actuelle.
- **Lame d'eau** et **Emprise** (contour jaune de la zone simulée) :
  afficher ou masquer.
- **CoSIA** : affiche l'occupation du sol sur le terrain (masquée par défaut).

### Console

L'état de la simulation est exposé dans `window.flood` :

```js
flood.state.h          // hauteurs d'eau par casier (m), lignes du nord au sud
flood.params           // paramètres de pluie et d'affichage
flood.runTo(3600)      // calcule jusqu'à t = 3600 s sans animation
flood.restart()        // remet l'eau à zéro
flood.view             // la GlobeView iTowns
```

## Méthode : le modèle à casiers

### Formulation

Le domaine est une grille régulière de casiers carrés. Chaque casier stocke
une hauteur d'eau `h`, au-dessus d'une altitude de fond `z`. On note
`η = z + h` la cote de la surface libre.

Les débits unitaires `q` (m²/s, par mètre de face) sont calculés sur les faces
entre deux casiers voisins. On utilise l'équation de quantité de mouvement
sans le terme d'advection (« inertie locale »), avec un frottement de Manning
traité de façon semi-implicite (Bates et al. 2010, éq. 11) :

```
q(t+Δt) = [ q(t) − g·h_flow·Δt·(η_j − η_i)/Δx ] / [ 1 + g·Δt·n²·|q(t)| / h_flow^(7/3) ]

h_flow = max(η_i, η_j) − max(z_i, z_j)
```

`h_flow` est la hauteur d'eau qui peut réellement passer entre les deux
casiers. Si `h_flow ≤ 0,1 mm`, la face est sèche (`q = 0`). Le coefficient `n`
d'une face est la moyenne de ceux des deux casiers.

Les hauteurs sont ensuite mises à jour par continuité :

```
h(t+Δt) = h(t) + Δt·(Σ q_entrants − Σ q_sortants)/Δx + pluie − infiltration − réseau
```

### Pas de temps

Le pas de temps est adaptatif. Il suit la condition proposée dans l'article :

```
Δt = α·Δx / √(g·h_max),   α = 0,7 par défaut
```

Il est plafonné à 10 s quand la grille est presque sèche. Il est aussi raccourci
pour tomber exactement sur la fin de la pluie. Avec des casiers de 2 m et
quelques dizaines de centimètres d'eau, il vaut environ 0,5 s.

### Termes sources et pertes

- **Pluie** : uniforme sur toute la grille, à intensité constante pendant la
  durée choisie.
- **Infiltration** : capacité constante (mm/h) selon l'occupation du sol,
  bornée par l'eau disponible dans le casier.
- **Réseau d'assainissement** : un débit uniforme (mm/h) retiré sur les
  casiers imperméables. C'est une représentation simplifiée des avaloirs.
- **Surfaces en eau** (classe CoSIA « Surface d'eau ») : elles absorbent toute
  l'eau qui y arrive.
- **Bords du domaine** : sortie libre. On applique un écoulement en régime
  normal le long de la pente du terrain, prolongée vers l'extérieur. Si le
  terrain remonte vers l'extérieur, le bord est fermé.

### Bâtiments

Les casiers couverts par une emprise BD TOPO sont surélevés de 10 m. La pluie
tombée sur les toits ruisselle donc vers la rue, et l'eau contourne les
bâtiments. La lame d'eau n'est pas dessinée sur ces casiers.

### Stabilité et conservation de la masse

Sur une face, le débit sortant est limité au quart de l'eau du casier amont,
puisqu'un casier a au plus quatre faces sortantes. Les hauteurs restent donc
positives et la masse est conservée exactement. Le bilan suivant est calculé
en continu et affiché dans le panneau :

```
pluie = en surface + infiltré + réseau + sorti par les bords + absorbé par l'eau
```

## Données

Toutes les données viennent de la Géoplateforme IGN (`data.geopf.fr`). Elles
sont chargées au démarrage, sans prétraitement, dans l'emprise simulée
(Lambert-93, EPSG:2154) :

| Donnée | Service / couche | Format | Usage |
| --- | --- | --- | --- |
| RGE ALTI 1 m | WMS `ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES` | BIL float32, une valeur par casier | altitude `z` |
| CoSIA 2021-2023 | WMS `IGNF_COSIA_2021-2023` | PNG, une couleur par classe | rugosité et infiltration |
| BD TOPO V3 | WFS `BDTOPO_V3:batiment` | GeoJSON | emprises des bâtiments (obstacles) |

Pour la vue 3D, on utilise aussi les orthophotos (WMTS), le relief (WMTS) et
les bâtiments extrudés (WFS BD TOPO).

### Construction de la grille

- **Emprise** : carré de 400 m centré sur 4,8575 E / 45,7608 N (Part-Dieu),
  converti en Lambert-93 pour que les casiers soient de vrais carrés de 2 m.
  La grille compte 200 × 200 = 40 000 casiers.
- **MNT** : les deux WMS sont demandés à 200 × 200 pixels sur cette emprise,
  donc un pixel correspond à un casier. Les valeurs sans donnée sont
  remplacées par l'altitude moyenne.
- **Occupation du sol** : chaque pixel CoSIA prend la classe dont la couleur
  est la plus proche. Le rééchantillonnage du WMS mélange les couleurs le long
  des limites de classes, d'où ce choix plutôt qu'une correspondance exacte.
- **Bâtiments** : les polygones BD TOPO sont rastérisés sur la grille dans un
  canvas. La règle de remplissage pair-impair laisse les cours intérieures
  ouvertes.

### Pourquoi les bâtiments viennent de la BD TOPO et pas de CoSIA

CoSIA classe en « Bâtiment » tout ce qui ressemble à un toit vu du ciel, y
compris les marquises des quais de la gare, les auvents et les débords de
toiture. Utilisés comme obstacles, ces casiers piégeaient l'eau en bandes
entre les quais, jusqu'à 2,3 m de profondeur.

Les obstacles sont donc les emprises BD TOPO, les mêmes que les bâtiments
affichés. Les casiers « Bâtiment » de CoSIA hors emprise BD TOPO deviennent
de la « Zone imperméable » : du sol scellé, sur lequel l'eau circule.

Sur la zone, la grille compte environ 51 % de bâtiments, 39 % de surfaces
imperméables et 10 % de surfaces perméables ou végétalisées.

## Paramètres

### Par classe d'occupation du sol

Ils sont définis dans `src/flood/landcover.js` et se règlent dans le menu
(**Paramètres du sol**, seulement pour les classes présentes sur la zone).

| Classe | n de Manning | Infiltration (mm/h) | Particularité |
| --- | --- | --- | --- |
| Bâtiment (BD TOPO) | 0,015 | 0 | obstacle (+10 m), imperméable |
| Zone imperméable | 0,015 | 0 | imperméable (réseau) |
| Zone perméable | 0,03 | 10 | |
| Sol nu | 0,03 | 10 | |
| Pelouse | 0,04 | 15 | |
| Culture | 0,05 | 15 | |
| Broussaille | 0,06 | 20 | |
| Feuillu / Conifère | 0,06 | 25 | |
| Surface d'eau | 0,03 | 0 | absorbe toute l'eau |
| Piscine / Serre | 0,015 | 0 | imperméable (réseau) |
| **Désimperméabilisé** (pinceau) | 0,04 | 30 | pleine terre |

Ce sont des ordres de grandeur pour un POC, à calibrer. Les couleurs des
classes rares en ville (conifère, sol nu, broussaille, culture, piscine,
serre) sont approximatives.

### Simulation

Dossier **Pluie et réseau** du menu :

| Paramètre | Défaut | Plage |
| --- | --- | --- |
| Intensité de pluie | 50 mm/h | 5 – 150 |
| Durée de la pluie | 30 min | 5 – 120 |
| Durée simulée | 90 min | 15 – 240 |
| Capacité du réseau | 15 mm/h | 0 – 60 |
| Vitesse d'animation | ×120 (secondes simulées par seconde réelle) | 10 – 600 |
| α (pas de temps) | 0,7 | 0,2 – 0,7 |

Le réseau est réglé à 15 mm/h par défaut plutôt qu'à 0. Sans réseau, les cours
fermées et les cuvettes du MNT se remplissent sans limite.

Constantes du code :

| Constante | Valeur | Fichier |
| --- | --- | --- |
| `AREA` (centre, côté, taille des casiers) | 4,8575 E / 45,7608 N, 400 m, 2 m | `floodUI.js` |
| `FRAME_BUDGET_MS` (calcul par image) | 10 ms | `floodUI.js` |
| `SAMPLE_EVERY` (pas de l'historique) | 60 s | `floodUI.js` |
| `H_MIN` (hauteur minimale d'écoulement) | 0,1 mm | `lisflood.js` |
| Surélévation des bâtiments | 10 m | `landcover.js` |

## Architecture du code

```
src/
├── index.js              vue iTowns : ortho, relief, bâtiments WFS, menu
└── flood/
    ├── loadGrid.js       emprise Lambert-93, MNT (BIL), CoSIA (PNG), BD TOPO (WFS) → grille
    ├── landcover.js      classes CoSIA, couleurs, paramètres hydrauliques
    ├── lisflood.js       solveur à casiers (aucune dépendance à iTowns)
    ├── waterMesh.js      lame d'eau, surfaces peintes et contour en 3D
    ├── brush.js          pinceau de désimperméabilisation
    └── floodUI.js        orchestration : menu, boucle de calcul, panneau, scénarios
public/
├── index.html
├── styles/itowns.css     styles du menu et du panneau
└── layers/JSONLayers/    configuration des couches de relief
```

### Le solveur (`lisflood.js`)

C'est un module pur, sans dépendance à iTowns, à three.js ni au DOM :

```js
import { createState, applyLandCover, resetState, step, stats } from './flood/lisflood.js';

const state = createState(grid, classes); // grid : { nx, ny, dx, z, landClass }
step(state, { rainIntensity, rainDuration, sewerCapacity, alpha }, maxDt);
stats(state); // { time, stored, flooded, hMax, rain, infiltrated, sewer, outflow, sink, balanceError }
```

`applyLandCover` calcule les tableaux par casier (`z`, `n`, `infiltration`,
`impervious`, `sink`) à partir des classes. Le solveur ne lit que ces
tableaux : n'importe quelle source de données peut les remplir.

Il tourne dans le thread principal, par tranches de 10 ms par image. Un pas
sur 40 000 casiers prend environ 2 à 3 ms, donc 30 min de pluie se calculent
en une dizaine de secondes. Le module peut être déplacé dans un Web Worker
sans modification.

### La visualisation (`waterMesh.js`)

- La lame d'eau est un `THREE.Mesh` en grille, avec un sommet par casier,
  ajouté à la scène iTowns.
- Pour chaque sommet, on précalcule sa position géocentrique au sol (EPSG:4978)
  et son vecteur vertical. Ces positions sont relatives au centre de la zone,
  pour garder la précision en float32.
- À chaque image, chaque sommet est remonté de `h + 3 cm`. Couleur et opacité
  suivent la hauteur d'eau. Les casiers secs passent sous le terrain, pour que
  le bord de l'eau rejoigne le sol.
- Le MNT de la simulation et le relief affiché viennent de la même source IGN,
  donc l'eau reste calée sur le terrain iTowns.

## Validation

- **Conservation de la masse** : l'erreur de bilan reste de l'ordre de
  1e-10 % (affichée dans le panneau).
- **Test d'étalement** : sur un terrain plat fermé, sans pluie, une colonne
  d'eau s'étale de façon symétrique (asymétrie de l'ordre de 1e-18) et le
  volume est conservé.
- **Test de pente** : sur un plan incliné à moitié perméable, avec pluie et
  réseau, le bilan est bouclé à 1e-12 près.
- **Test dans le navigateur** (Chromium sans écran) : chargement des données,
  simulation, pinceau et comparaison à une référence (voir le tableau
  d'exemple plus haut).

## Limites

- **Infiltration constante** : le sol ne se sature pas et il n'y a pas de
  sous-sol. Pas de modèle de type Green-Ampt ou Horton.
- **Réseau simplifié** : un seul débit uniforme, sans avaloirs, sans
  capacité de conduites et sans débordement du réseau.
- **MNT** : le RGE ALTI ne contient ni bordures de trottoir ni avaloirs. Les
  cuvettes du terrain retiennent l'eau ; la hauteur max (environ 1,5 m) se
  trouve dans l'une d'elles.
- **Bâtiments** : hauteur d'obstacle fixe (10 m). Les passages sous les
  bâtiments ne sont pas représentés.
- **Zone limitée** à 400 × 400 m, à une résolution de 2 m. L'eau venant de
  l'extérieur n'est pas prise en compte.
- **Pas de calage** : les paramètres sont des ordres de grandeur.

## Évolutions prévues

- **Modèle de données voxel issu du LidarHD**, avec une couche de sous-sol. Il
  remplacera `loadGrid.js` en fournissant les tableaux du solveur (altitude,
  rugosité, infiltration, imperméabilité). Il permettra aussi une
  infiltration liée au sous-sol (capacité de stockage, saturation).
- **Optimisation de la désimperméabilisation** : placer automatiquement les
  surfaces à désimperméabiliser pour minimiser l'eau en surface ou la surface
  inondée, à surface désimperméabilisée donnée. Le solveur sert alors de
  fonction coût.
- Pluies de projet (hyétogrammes de type Chicago ou double triangle) à la
  place d'une intensité constante.
- Calcul dans un Web Worker ou en WebGPU pour des zones plus grandes ou plus
  fines.

## Déploiement

Le workflow `.github/workflows/deploy.yml` se lance à chaque push sur
`master`. Il exécute `npm ci` puis `npm run build`, copie `index.html`,
`styles/` et `layers/` dans `dist/`, et publie le tout sur GitHub Pages.

Prérequis : dans les paramètres du dépôt GitHub (Settings → Pages), régler la
source sur **GitHub Actions**.

## Références

- Bates P. D., Horritt M. S., Fewtrell T. J. (2010). *A simple inertial
  formulation of the shallow water equations for efficient two-dimensional
  flood inundation modelling*. Journal of Hydrology 387, 33–45.
- IGN : [CoSIA][cosia], [RGE ALTI][rgealti], [BD TOPO][bdtopo],
  [Géoplateforme][geopf].
- [iTowns][itowns] : [documentation][itowns:API], [exemples][itowns:examples].
- Visualisation 3-30-300 du projet IA.rbre : [itowns-accessibility][accessibility].

[itowns]: https://github.com/iTowns/itowns
[itowns:API]: http://www.itowns-project.org/itowns/docs/#home
[itowns:examples]: http://www.itowns-project.org/itowns/examples/
[accessibility]: https://github.com/VCityTeam/itowns-accessibility
[cosia]: https://geoservices.ign.fr/cosia
[rgealti]: https://geoservices.ign.fr/rgealti
[bdtopo]: https://geoservices.ign.fr/bdtopo
[geopf]: https://geoplateforme.fr/
