"use strict";

// Offline point notes addressed by the December 16 coverage revision.
// Match the exported version so a later edit or reopening takes precedence.
const resolvedNotes = new Map([
  ["1e2ccf3d-de57ccdd-f3531955-ae9296af", 1],
  ["48e31c92-873254ac-d8095dfc-69fba84a", 1],
  ["761752bd-71f81346-1a077c1a-e47e5fd4", 1],
]);

// The previous browser format stored only trace numbers. These inclusive
// ranges match identical geometries and properties in the two layer exports.
// Each row gives the old first and last trace numbers and the new ID offset.
const legacyReviews = {
  from: -587908851,
  to: 1977339651,
  unchanged: [
    [2, 404, 0], [405, 405, 196], [406, 415, -1], [416, 417, 2],
    [418, 419, -2], [420, 600, 0], [601, 766, 1], [770, 1135, 0],
    [1137, 1831, -1], [1832, 1872, 0], [1874, 2415, -1], [2417, 2422, -1],
    [2425, 3130, 1], [3132, 3132, -708], [3133, 3758, -1], [3759, 3759, 4],
    [3760, 3764, -2], [3765, 4176, -1], [4178, 4240, -2], [4241, 4244, -1],
    [4245, 4245, -6], [4246, 4307, -2], [4308, 4673, -1], [4675, 4700, -1],
    [4701, 4786, 0], [4788, 4794, 0], [4796, 5850, 0],
  ],
};
