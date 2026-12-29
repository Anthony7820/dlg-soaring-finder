/* ===========================================================================
   landcover.js — USGS NLCD land cover, and what it means for thermals.

   WHAT THIS IMPROVES ON: the app derived "greenness" from a Green Leaf Index
   computed off Esri satellite RGB. That reads brightness, so it cannot tell a
   closed forest canopy from a watered sports pitch -- both come back green --
   and it is sampled from an imagery mosaic whose tiles were flown in
   different seasons and years.

   NLCD is a classified product: 30 m, surveyed, 16 classes, and it separates
   exactly the things that matter here. In southern California the difference
   between chaparral (shrub/scrub), annual grassland and bare rock is most of
   the thermal story, and all three look similar to a greenness index.

   WHY BOWEN RATIO: the Allen updraft model is driven by SENSIBLE heat flux,
   and the split of net radiation between sensible and latent heat is the
   Bowen ratio. Land cover is the dominant control on it -- irrigated crops
   dump radiation into evaporation and make poor triggers; dry chaparral and
   bare rock put it into the air. The app was estimating Bowen from dewpoint
   depression alone, which captures the airmass but not the ground.

   SOURCE: USGS MRLC WMS, CORS-enabled, no token.
   =========================================================================== */
(function (global) {
  'use strict';

  var WMS = 'https://www.mrlc.gov/geoserver/mrlc_display/wms';

  // MRLC publishes NLCD per region on different vintages. Pick by longitude
  // and latitude rather than serving the lower-48 layer everywhere, which
  // returns transparent nodata over Alaska, Hawaii and Puerto Rico -- and
  // transparent nodata read as a class would silently mean "water".
  var REGIONS = [
    { layer: 'NLCD_2016_Land_Cover_AK',  year: 2016, w: -170, s: 51,   e: -129, n: 72 },
    { layer: 'NLCD_2001_Land_Cover_HI',  year: 2001, w: -161, s: 18.5, e: -154, n: 23 },
    { layer: 'NLCD_2001_Land_Cover_PR',  year: 2001, w:  -68, s: 17.5, e:  -64, n: 19 },
    { layer: 'NLCD_2021_Land_Cover_L48', year: 2021, w: -128, s: 23,   e:  -65, n: 50 }
  ];
  function regionFor(lon, lat) {
    for (var i = 0; i < REGIONS.length; i++) {
      var R = REGIONS[i];
      if (lon >= R.w && lon <= R.e && lat >= R.s && lat <= R.n) return R;
    }
    return null;                     // outside the US: no NLCD, say so honestly
  }

  // [r,g,b, code, label, bowen, triggerWeight]
  // bowen: typical midday beta (H/LE). trigger: 0..1 relative thermal strength.
  var LEGEND = [
    [ 70,107,159, 11, 'open water',        0.10, 0.02],
    [209,222,248, 12, 'ice / snow',        0.30, 0.05],
    [222,197,197, 21, 'developed, open',   1.20, 0.60],
    [217,146,130, 22, 'developed, low',    2.00, 0.75],
    [235,  0,  0, 23, 'developed, medium', 3.00, 0.82],
    [171,  0,  0, 24, 'developed, high',   4.00, 0.85],
    [179,172,159, 31, 'barren rock/sand',  5.00, 1.00],
    [104,171, 95, 41, 'deciduous forest',  0.50, 0.30],
    [ 28, 95, 44, 42, 'evergreen forest',  0.60, 0.28],
    [181,197,143, 43, 'mixed forest',      0.55, 0.30],
    [204,184,121, 52, 'shrub / scrub',     2.50, 0.88],
    [223,223,194, 71, 'grassland',         1.50, 0.72],
    [220,217, 57, 81, 'pasture / hay',     0.80, 0.45],
    [171,108, 40, 82, 'cultivated crops',  0.60, 0.38],
    [184,217,235, 90, 'woody wetland',     0.25, 0.10],
    [108,159,184, 95, 'herbaceous wetland',0.20, 0.08]
  ];

  var BY_CODE = {};
  LEGEND.forEach(function (L) {
    BY_CODE[L[3]] = { code: L[3], label: L[4], bowen: L[5], trigger: L[6] };
  });

  // The served PNG is palette-mode and the colours come back a few units off
  // exact legend values, so match to nearest rather than requiring equality.
  var LUT = new Int16Array(32 * 32 * 32).fill(-1);
  (function buildLUT() {
    for (var r = 0; r < 32; r++) for (var g = 0; g < 32; g++) for (var b = 0; b < 32; b++) {
      var best = -1, bd = Infinity;
      var R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
      for (var i = 0; i < LEGEND.length; i++) {
        var d = (LEGEND[i][0] - R) * (LEGEND[i][0] - R)
              + (LEGEND[i][1] - G) * (LEGEND[i][1] - G)
              + (LEGEND[i][2] - B) * (LEGEND[i][2] - B);
        if (d < bd) { bd = d; best = LEGEND[i][3]; }
      }
      // Too far from every legend colour: nodata / outside the lower 48.
      LUT[(r << 10) | (g << 5) | b] = bd > 2600 ? 0 : best;
    }
  })();

  function codeFor(R, G, B) {
    return LUT[((R >> 3) << 10) | ((G >> 3) << 5) | (B >> 3)];
  }

  var R_M = 20037508.342789244;
  function tileBBox(z, x, y) {
    var s = 2 * R_M / Math.pow(2, z);
    return [-R_M + x * s, R_M - (y + 1) * s, -R_M + (x + 1) * s, R_M - y * s];
  }
  function tileLonLat(z, x, y) {
    var n = Math.pow(2, z);
    var lon = (x + 0.5) / n * 360 - 180;
    var t = Math.PI - 2 * Math.PI * (y + 0.5) / n;
    var lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(t) - Math.exp(-t)));
    return [lon, lat];
  }
  function tileURL(z, x, y) {
    var ll = tileLonLat(z, x, y);
    var R = regionFor(ll[0], ll[1]);
    if (!R) return null;
    var b = tileBBox(z, x, y);
    return WMS + '?service=WMS&version=1.1.1&request=GetMap'
      + '&layers=' + R.layer + '&styles=&srs=EPSG:3857'
      + '&bbox=' + b.join(',') + '&width=256&height=256&format=image/png';
  }
  /** Which NLCD product covers this point, if any. null = outside the US. */
  function regionAt(lat, lon) {
    var R = regionFor(lon, lat);
    return R ? { layer: R.layer, year: R.year } : null;
  }

  var cache = new Map();
  var available = true;             // flips false if the tiles cannot be read

  function loadTile(z, x, y) {
    var key = z + '/' + x + '/' + y;
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    if (!available) return Promise.resolve(null);
    var url = tileURL(z, x, y);
    if (!url) { cache.set(key, null); return Promise.resolve(null); }
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 20000);
      img.onload = function () {
        if (done) return; done = true; clearTimeout(timer);
        try {
          var cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
          var ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          var d = ctx.getImageData(0, 0, 256, 256).data;
          var out = new Uint8Array(256 * 256);
          for (var i = 0; i < 256 * 256; i++) {
            // Fully transparent means no data, not "water".
            out[i] = d[i * 4 + 3] < 20 ? 0 : codeFor(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
          }
          cache.set(key, out);
          resolve(out);
        } catch (e) { available = false; resolve(null); }
      };
      img.onerror = function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } };
      img.src = url;
    });
  }

  function info(code) { return BY_CODE[code] || null; }

  /** Area-weighted mean Bowen and trigger over a set of class codes. */
  function summarise(codes) {
    var n = 0, bow = 0, trig = 0, counts = {};
    for (var i = 0; i < codes.length; i++) {
      var c = codes[i]; if (!c) continue;
      var d = BY_CODE[c]; if (!d) continue;
      counts[c] = (counts[c] || 0) + 1;
      bow += d.bowen; trig += d.trigger; n++;
    }
    if (!n) return null;
    var top = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    return {
      bowen: bow / n, trigger: trig / n, n: n,
      dominant: BY_CODE[+top[0]] ? BY_CODE[+top[0]].label : null,
      dominantCode: +top[0],
      share: counts[top[0]] / n
    };
  }

  global.LandCover = {
    loadTile: loadTile, info: info, summarise: summarise,
    codeFor: codeFor, tileURL: tileURL, regionAt: regionAt,
    available: function () { return available; },
    legend: function () { return LEGEND.map(function (L) { return { code: L[3], label: L[4], bowen: L[5], trigger: L[6] }; }); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
