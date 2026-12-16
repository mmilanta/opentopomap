"use strict";

// Latemar orthophoto bounds in EPSG:3857 and detail rectangles in base pixels.
const imageWidth = 7960;
const imageHeight = 7731;
const extent = [1283179.7703740646, 5836615.465848792, 1294311.7194533919, 5847427.445904016];
// Larger 20 cm survey tiles, given as top-left and size in base image pixels.
const surveyTiles = [
  [4280, 2340, 400, 400], [4680, 2340, 150, 400],
  [4210, 2740, 400, 400], [4610, 2740, 230, 160], [3400, 2760, 400, 400],
  [1580, 5670, 400, 400], [1410, 6070, 330, 340], [1740, 6070, 270, 340],
  [700, 5730, 400, 220],
  [600, 6130, 400, 400], [1000, 6130, 200, 290], [600, 6530, 400, 340],
];
