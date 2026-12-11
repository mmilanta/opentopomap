// Web Mercator (EPSG:3857) projection, OSM Slippy Map XYZ math, and metatile planning.
// Coordinate convention:
//   mx increases East  in [-HALF_WORLD, +HALF_WORLD]
//   my increases South in [-HALF_WORLD, +HALF_WORLD] (matches Canvas 2D and XYZ tile Y)

export const EARTH_RADIUS = 6378137;
export const WORLD_SIZE = 2 * Math.PI * EARTH_RADIUS; // 40075016.68557849 m
export const HALF_WORLD = WORLD_SIZE / 2;             // 20037508.342789244 m
export const MAX_LAT = 85.0511287798066;

export function lonLatToMerc(lon, lat) {
  const mx = (lon / 180) * HALF_WORLD;
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const sinLat = Math.sin((clamped * Math.PI) / 180);
  const my = -0.5 * Math.log((1 + sinLat) / (1 - sinLat)) * EARTH_RADIUS;
  return [mx, my];
}

export function mercToLonLat(mx, my) {
  const lon = (mx / HALF_WORLD) * 180;
  const lat = ((2 * Math.atan(Math.exp(-my / EARTH_RADIUS)) - Math.PI / 2) * 180) / Math.PI;
  return [lon, lat];
}

export function mercToLat(my) {
  return ((2 * Math.atan(Math.exp(-my / EARTH_RADIUS)) - Math.PI / 2) * 180) / Math.PI;
}

export function tileSpanMerc(z) {
  return WORLD_SIZE / Math.pow(2, z);
}

export function tileBoundsMerc(z, x, y) {
  const span = tileSpanMerc(z);
  const mx0 = -HALF_WORLD + x * span;
  const my0 = -HALF_WORLD + y * span;
  return [mx0, my0, mx0 + span, my0 + span];
}

export function lonLatToTile(lon, lat, z) {
  const n = Math.pow(2, z);
  const [mx, my] = lonLatToMerc(lon, lat);
  const tx = Math.floor(((mx + HALF_WORLD) / WORLD_SIZE) * n);
  const ty = Math.floor(((my + HALF_WORLD) / WORLD_SIZE) * n);
  return [
    Math.max(0, Math.min(n - 1, tx)),
    Math.max(0, Math.min(n - 1, ty)),
  ];
}

export function bboxToTileRange(south, west, north, east, z) {
  const [xMin, yMin] = lonLatToTile(west, north, z);
  const [xMax, yMax] = lonLatToTile(east, south, z);
  return { z, xMin, xMax, yMin, yMax };
}

export function tileRangeToBboxLatLon(range) {
  const [mx0, my0] = tileBoundsMerc(range.z, range.xMin, range.yMin);
  const [, , mx1, my1] = tileBoundsMerc(range.z, range.xMax, range.yMax);
  const [west, north] = mercToLonLat(mx0, my0);
  const [east, south] = mercToLonLat(mx1, my1);
  return [south, west, north, east];
}

// CSS px per Mercator metre at zoom z (constant across the whole planet for a given z).
export function mercScale(z, tileSize = 256) {
  return (tileSize * Math.pow(2, z)) / WORLD_SIZE;
}

// Canonical ground CSS px per metre (referenced at 45 deg latitude) for zoom-dependent
// styling thresholds (widthScale, minor contour cutoff, inkZoom) so they never jump
// across horizontal tile boundaries anywhere on Earth.
export function effectiveScale(z, tileSize = 256) {
  return mercScale(z, tileSize) / Math.SQRT1_2;
}

// Group a tile range into globally aligned metaSize x metaSize blocks, trimmed to the
// requested sub-rectangle within each block so we never waste work on unrequested tiles.
export function planMetatiles(range, metaSize = 4) {
  const { z, xMin, xMax, yMin, yMax } = range;
  const n = Math.pow(2, z);
  const m = Math.min(metaSize, n);
  const mx0 = Math.floor(xMin / m) * m;
  const my0 = Math.floor(yMin / m) * m;
  const metatiles = [];

  for (let ty = my0; ty <= yMax; ty += m) {
    for (let tx = mx0; tx <= xMax; tx += m) {
      const subX0 = Math.max(tx, xMin);
      const subX1 = Math.min(tx + m - 1, xMax, n - 1);
      const subY0 = Math.max(ty, yMin);
      const subY1 = Math.min(ty + m - 1, yMax, n - 1);
      if (subX0 > subX1 || subY0 > subY1) continue;
      const tiles = [];
      for (let y = subY0; y <= subY1; y++) {
        for (let x = subX0; x <= subX1; x++) {
          tiles.push({ x, y, dx: x - subX0, dy: y - subY0 });
        }
      }
      metatiles.push({
        z,
        tx0: subX0,
        ty0: subY0,
        metaW: subX1 - subX0 + 1,
        metaH: subY1 - subY0 + 1,
        tiles,
      });
    }
  }
  return metatiles;
}
