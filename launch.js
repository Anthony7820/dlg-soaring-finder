/* ===========================================================================
   launch.js — can you actually stand there and throw?

   The app could tell you where the lift was and nothing at all about whether
   you could get a glider into it. A 95/100 thermal trigger in the middle of a
   closed-canopy forest, a reservoir, or a fenced military range is not a
   place you can fly, and ranking it first is worse than not ranking it.

   A discus launch needs real ground: you spin a 1.5 m wingspan through a full
   circle and release at head height. That wants open, reasonably flat, public
   ground with nothing in the arc.

   SOURCE: OpenStreetMap via Overpass. OSM landcover is categorical and
   human-surveyed, which is exactly what the existing Green Leaf Index cannot
   give -- GLI reads brightness and greenness off satellite RGB, so a closed
   forest canopy and a watered sports pitch both come back "green" despite
   behaving in opposite ways. Forest transpires hard AND shades the ground, so
   it is a poor thermal trigger; dry grass bakes and triggers well. Where OSM
   knows the surface, that beats guessing from pixels.
   =========================================================================== */
(function (global) {
  'use strict';

  var ENDPOINTS = [
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass-api.de/api/interpreter'
  ];

  // Ground you can launch from, best first. The weight is surface quality for
  // a discus launch: short mown grass is ideal, scrub is rough but workable.
  var LAUNCHABLE = {
    'leisure=pitch':             { w: 1.00, label: 'sports pitch' },
    'leisure=park':              { w: 0.95, label: 'park' },
    'leisure=common':            { w: 0.95, label: 'common' },
    'leisure=recreation_ground': { w: 0.95, label: 'recreation ground' },
    'leisure=golf_course':       { w: 0.70, label: 'golf course' },
    'landuse=grass':             { w: 0.95, label: 'grass' },
    'landuse=meadow':            { w: 0.90, label: 'meadow' },
    'landuse=village_green':     { w: 0.95, label: 'green' },
    'landuse=recreation_ground': { w: 0.95, label: 'recreation ground' },
    'landuse=greenfield':        { w: 0.75, label: 'open ground' },
    'natural=grassland':         { w: 0.88, label: 'grassland' },
    'natural=heath':             { w: 0.72, label: 'heath' },
    'natural=scrub':             { w: 0.45, label: 'scrub' },
    'natural=beach':             { w: 0.70, label: 'beach' },
    'natural=sand':              { w: 0.62, label: 'sand' },
    'natural=bare_rock':         { w: 0.58, label: 'bare rock' },
    'natural=scree':             { w: 0.35, label: 'scree' },
    // Farmland is open but it is someone's crop; usable off-season at the
    // edges, so it is listed low rather than excluded outright.
    'landuse=farmland':          { w: 0.40, label: 'farmland' }
  };

  // Ground you cannot launch from, and that also changes the thermal picture.
  var BLOCKING = {
    'natural=wood':      { label: 'woodland',  cover: 'forest' },
    'landuse=forest':    { label: 'forest',    cover: 'forest' },
    'natural=water':     { label: 'water',     cover: 'water' },
    'natural=wetland':   { label: 'wetland',   cover: 'wet' },
    'landuse=reservoir': { label: 'reservoir', cover: 'water' },
    'landuse=military':  { label: 'military land', cover: 'other' },
    'landuse=quarry':    { label: 'quarry',    cover: 'bare' }
  };

  var S = { state: 'empty', sites: [], blockers: [], bbox: null, at: 0 };

  function tagKey(t) {
    if (!t) return null;
    var keys = ['leisure', 'landuse', 'natural'];
    for (var i = 0; i < keys.length; i++) if (t[keys[i]]) {
      var k = keys[i] + '=' + t[keys[i]];
      if (LAUNCHABLE[k] || BLOCKING[k]) return k;
    }
    return null;
  }

  // Shoelace in metres, using a local equirectangular approximation.
  function areaM2(ring, lat0) {
    var mPerLat = 111320, mPerLon = 111320 * Math.cos(lat0 * Math.PI / 180);
    var a = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][1] * mPerLon, yi = ring[i][0] * mPerLat;
      var xj = ring[j][1] * mPerLon, yj = ring[j][0] * mPerLat;
      a += xj * yi - xi * yj;
    }
    return Math.abs(a / 2);
  }

  function centroid(ring) {
    var la = 0, lo = 0;
    for (var i = 0; i < ring.length; i++) { la += ring[i][0]; lo += ring[i][1]; }
    return { lat: la / ring.length, lon: lo / ring.length };
  }

  function inRing(lat, lon, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var yi = ring[i][0], xi = ring[i][1], yj = ring[j][0], xj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) &&
          (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
    }
    return inside;
  }

  function metresBetween(aLat, aLon, bLat, bLon) {
    var r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2)
          + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  // A discus launch sweeps a ~1.5 m span through a full turn and the pilot
  // takes several steps, so anything under about 20 m across is not a launch
  // site however green it is. 400 m2 is that circle; below it, reject.
  var MIN_AREA_M2 = 400;
  var GOOD_AREA_M2 = 12000;          // ~110 m square: comfortable

  function query(b) {
    var bbox = b.south.toFixed(5) + ',' + b.west.toFixed(5) + ',' + b.north.toFixed(5) + ',' + b.east.toFixed(5);
    return '[out:json][timeout:25];('
      + 'way["leisure"~"^(park|pitch|golf_course|common|recreation_ground)$"](' + bbox + ');'
      + 'way["landuse"~"^(grass|meadow|recreation_ground|village_green|farmland|greenfield|forest|military|quarry|reservoir)$"](' + bbox + ');'
      + 'way["natural"~"^(grassland|heath|scrub|beach|sand|bare_rock|scree|wood|water|wetland)$"](' + bbox + ');'
      + ');out tags geom;';
  }

  async function loadFor(b) {
    var bbox = [b.west, b.south, b.east, b.north];
    if (S.state === 'ready' && S.bbox &&
        S.bbox[0] <= bbox[0] && S.bbox[1] <= bbox[1] && S.bbox[2] >= bbox[2] && S.bbox[3] >= bbox[3] &&
        Date.now() - S.at < 30 * 60 * 1000) return S;
    if (S.state === 'loading') return S;
    S.state = 'loading';

    var pad = [(bbox[2] - bbox[0]) * 0.25, (bbox[3] - bbox[1]) * 0.25];
    var q = { west: bbox[0] - pad[0], south: bbox[1] - pad[1], east: bbox[2] + pad[0], north: bbox[3] + pad[1] };

    var json = null;
    for (var i = 0; i < ENDPOINTS.length && !json; i++) {
      try {
        var ctrl = new AbortController(), to = setTimeout(function () { ctrl.abort(); }, 25000);
        var res = await fetch(ENDPOINTS[i], {
          method: 'POST', body: 'data=' + encodeURIComponent(query(q)), signal: ctrl.signal
        });
        clearTimeout(to);
        if (res.ok) json = await res.json();
      } catch (e) { /* next mirror */ }
    }
    if (!json) { S.state = 'failed'; return S; }

    var sites = [], blockers = [];
    (json.elements || []).forEach(function (el) {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 3) return;
      var key = tagKey(el.tags); if (!key) return;
      var ring = el.geometry.map(function (g) { return [g.lat, g.lon]; });
      var c = centroid(ring);
      var a = areaM2(ring, c.lat);
      var name = (el.tags && (el.tags.name || el.tags['addr:housename'])) || null;

      if (BLOCKING[key]) { blockers.push({ ring: ring, key: key, label: BLOCKING[key].label, cover: BLOCKING[key].cover }); return; }

      var def = LAUNCHABLE[key];
      if (a < MIN_AREA_M2) return;
      // access=private/no is an explicit "you may not be here"; drop it rather
      // than send someone to a locked field.
      var acc = el.tags && (el.tags.access || el.tags.foot);
      if (acc === 'private' || acc === 'no') return;
      sites.push({
        ring: ring, centroid: c, areaM2: a, key: key, name: name,
        surface: def.label, surfaceW: def.w,
        permissive: acc === 'permissive' || acc === 'customers'
      });
    });

    S.sites = sites; S.blockers = blockers; S.bbox = [q.west, q.south, q.east, q.north];
    S.at = Date.now(); S.state = 'ready';
    return S;
  }

  /** Landcover class at a point, for the thermal model. null = OSM says nothing. */
  function coverAt(lat, lon) {
    for (var i = 0; i < S.blockers.length; i++)
      if (inRing(lat, lon, S.blockers[i].ring)) return S.blockers[i].cover;
    for (var j = 0; j < S.sites.length; j++)
      if (inRing(lat, lon, S.sites[j].ring)) {
        var k = S.sites[j].key;
        if (k === 'natural=bare_rock' || k === 'natural=sand' || k === 'natural=scree' || k === 'natural=beach') return 'bare';
        return 'open';
      }
    return null;
  }

  /**
   * Best launchable ground near a point.
   * slopeAt(lat,lon) -> degrees, supplied by the caller so this module does
   * not need the terrain grid.
   */
  function nearest(lat, lon, slopeAt, maxM) {
    if (S.state !== 'ready' || !S.sites.length) return null;
    var cap = maxM || 1500, best = null;
    for (var i = 0; i < S.sites.length; i++) {
      var s = S.sites[i];
      // Centroid distance first. A 25 mi search loads >20k polygons and this
      // runs per ranked candidate, so testing containment against every one
      // of them turned the search into a 30-second wait. The centroid is a
      // cheap conservative filter; containment is only asked when the point
      // is plausibly inside, judged against the site's own radius.
      var d = metresBetween(lat, lon, s.centroid.lat, s.centroid.lon);
      if (d > cap) continue;
      if (d > 0 && d < Math.sqrt(s.areaM2) && inRing(lat, lon, s.ring)) d = 0;
      var size = Math.max(0, Math.min(1, (s.areaM2 - MIN_AREA_M2) / (GOOD_AREA_M2 - MIN_AREA_M2)));
      var flat = 1;
      if (typeof slopeAt === 'function') {
        var deg = slopeAt(s.centroid.lat, s.centroid.lon);
        // Up to ~8 deg you can still plant your feet and spin; beyond ~20 it
        // is a scramble, not a launch.
        if (deg != null) flat = Math.max(0, Math.min(1, 1 - (deg - 8) / 14));
      }
      var near = 1 - Math.min(1, d / cap);
      var score = 0.34 * s.surfaceW + 0.24 * size + 0.24 * flat + 0.18 * near;
      if (!best || score > best.score)
        best = { score: score, distanceM: d, site: s, flat: flat, sizeN: size,
                 name: s.name, surface: s.surface, areaM2: s.areaM2 };
    }
    return best;
  }

  global.Launch = {
    loadFor: loadFor, nearest: nearest, coverAt: coverAt,
    state: function () { return S.state; },
    count: function () { return S.sites.length; },
    sites: function () { return S.sites.slice(); },
    MIN_AREA_M2: MIN_AREA_M2
  };
})(typeof window !== 'undefined' ? window : globalThis);
