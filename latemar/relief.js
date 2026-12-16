"use strict";

// Visual relief only. All linework comes from OSM or hand-drawn edits.
function shadedRelief() {
  const size = 512;
  const credit = '<a href="https://mapterhorn.com/attribution/">Mapterhorn · elevation sources</a>';
  const Relief = L.GridLayer.extend({
    createTile({x, y, z}, done) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      const img = new Image();
      img.crossOrigin = "anonymous";
      let factor = 1;
      function request() {
        img.src = "https://tiles.mapterhorn.com/" + [z, Math.floor(x/factor), Math.floor(y/factor)].join("/") + ".webp";
      }
      img.onerror = () => {
        // Worldwide tiles end at z12 outside the regional DEM footprints.
        if (z <= 12) return done(Error("No elevation tile"), canvas);
        z--;
        factor *= 2;
        request();
      };
      img.onload = () => {
        try {
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, size, size);
          const rgb = pixels.data, heights = new Float32Array(size*size);
          for (let i = 0; i < heights.length; i++) {
            heights[i] = rgb[4*i]*256 + rgb[4*i+1] + rgb[4*i+2]/256 - 32768;
          }
          const world = 2 ** z;
          const lat = Math.atan(Math.sinh(Math.PI * (1 - 2*(Math.floor(y/factor)+.5)/world)));
          const spacing = 40075016.686 * Math.cos(lat) / (size * world);
          // Central differences with one-sided derivatives at tile edges.
          for (let j = 0; j < size; j++) {
            const top = j ? size : 0, bottom = j < size-1 ? size : 0;
            for (let k = 0; k < size; k++) {
              const i = j*size+k, left = k ? 1 : 0, right = k < size-1 ? 1 : 0;
              const dx = (heights[i+right]-heights[i-left])/((right+left)*spacing);
              const dy = (heights[i+bottom]-heights[i-top])*size/((top+bottom)*spacing);
              const normal = Math.sqrt(1 + dx*dx + dy*dy);
              const shade = 103 + 115*(.55 + .59*dx + .59*dy)/normal - 26*(1-1/normal);
              rgb[i*4] = shade;
              rgb[i*4+1] = shade+4;
              rgb[i*4+2] = shade+6;
              rgb[i*4+3] = 255;
            }
          }
          ctx.putImageData(pixels, 0, 0);
          if (factor > 1) {
            const width = size/factor;
            ctx.drawImage(canvas, x%factor*width, y%factor*width, width, width, 0, 0, size, size);
          }
          done(null, canvas);
        } catch (err) { done(err, canvas); }
      };
      request();
      return canvas;
    },
  });
  return new Relief({maxNativeZoom: 15, maxZoom: 21, noWrap: true, attribution: credit});
}
