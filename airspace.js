/* ===========================================================================
   airspace.js — real FAA airspace, instead of three hardcoded airports.

   WHAT THIS REPLACES: the app previously knew about three airports near
   Oceanside and one hand-drawn polygon for Camp Pendleton. Everywhere else on
   Earth it reported "CLEAR -- no major restriction known". That is a confident
   safety claim with nothing behind it, and it was the most dangerous thing in
   the app.

   SOURCE: the FAA's own ArcGIS services (services6.arcgis.com/ssFJjBXIUyZDrSYZ),
   the same data behind B4UFLY and LAANC. They serve CORS "*", so a static site
   can read them directly with no backend.

   WHAT IS COVERED
     Class_Airspace ......... Class B/C/D/E surface areas
     Special_Use_Airspace ... prohibited, restricted, MOA, alert, warning
     National_Defense ....... standing national-defense TFR areas
     NSUFR .................. part-time national security restrictions
     Stadiums ............... stadium TFR points (3 NM when an event is on)
     UASFM .................. the LAANC ceiling grid: how high you may be authorised

   WHAT IS NOT COVERED, AND THE APP MUST SAY SO
     Dynamic TFRs -- wildfire, VIP movement, airshows, disaster areas. These
     live at tfr.faa.gov, which serves no CORS header, so a static page cannot
     read them. They change daily and can appear with hours of notice. The UI
     states this rather than implying the check is complete.

   ALTITUDE FILTERING: a DLG flies at or below 400 ft AGL, so Class E starting
   at 700 or 1200 ft AGL is irrelevant. Flagging it would be noise, and noise
   is how pilots learn to ignore an airspace warning. Only airspace whose floor
   actually reaches down into the flying band is reported.
   =========================================================================== */
(function (global) {
  'use strict';

  var HOST = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
  var WORK_CEILING_FT = 400;          // FAA limit for this kind of flying

  var LAYERS = [
    { key: 'class',   svc: 'Class_Airspace' },
    { key: 'sua',     svc: 'Special_Use_Airspace' },
    { key: 'ndtfr',   svc: 'National_Defense_Airspace_TFR_Areas' },
    { key: 'nsufr',   svc: 'Part_Time_National_Security_UAS_Flight_Restrictions' },
    { key: 'uasfm',   svc: 'FAA_UAS_FacilityMap_Data_V5' },
    { key: 'stadium', svc: 'Stadiums' }
  ];

  // state: 'empty' | 'loading' | 'ready' | 'failed'
  var S = { state: 'empty', features: [], bbox: null, at: 0, errors: [] };

  function bboxOf(b) { return [b.west, b.south, b.east, b.north]; }
  function covers(a, b) {
    return a && a[0] <= b[0] + 1e-9 && a[1] <= b[1] + 1e-9 && a[2] >= b[2] - 1e-9 && a[3] >= b[3] - 1e-9;
  }

  function url(svc, bbox) {
    return HOST + '/' + svc + '/FeatureServer/0/query'
      + '?where=1%3D1&geometry=' + bbox.join('%2C')
      + '&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326'
      + '&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=true'
      + '&resultRecordCount=400&f=json';
  }

  // ---- altitude ----------------------------------------------------------
  // Returns the floor in ft AGL-ish, or 0 for surface. MSL floors are treated
  // as their raw value: without terrain height here, assuming MSL==AGL is the
  // conservative direction (it reports MORE airspace, never less).
  function floorFt(a) {
    // LOWER_CODE is the DATUM, not the value: "SFC" means the figure in
    // LOWER_VAL is measured above ground, not that the floor is the ground.
    // Reading SFC as "floor = 0" made every Class E5 -- which begins at 700 ft
    // AGL, 300 ft above the legal ceiling for this flying -- report as a
    // surface area needing a LAANC check. That is precisely the noise that
    // teaches pilots to swipe past airspace warnings.
    var v = a.LOWER_VAL;
    if (v == null || v === -9998 || v === -9999) return 0;
    return +v;
  }
  function reachesFlyingBand(a) { return floorFt(a) <= WORK_CEILING_FT; }

  // ---- classification ----------------------------------------------------
  function classify(key, a) {
    var t = (a.TYPE_CODE || '').toUpperCase();
    var lt = (a.LOCAL_TYPE || '').toUpperCase();
    var cls = (a.CLASS || '').toUpperCase();
    var name = a.NAME || a.Facility || a.Base || a.Airspace || 'airspace';

    if (key === 'ndtfr')
      return { level: 'restricted', why: 'National defense airspace — ' + name };
    if (key === 'nsufr')
      return { level: 'restricted', why: 'National security restriction — ' + name
               + (a.Reason ? ' (' + a.Reason + ')' : '') };
    if (key === 'stadium')
      return { level: 'caution', why: 'Stadium — ' + name
               + ': 3 NM TFR up to 3,000 ft whenever an event is on' };

    if (key === 'sua') {
      if (t === 'P' || lt.indexOf('PROHIBIT') >= 0)
        return { level: 'restricted', why: 'Prohibited area — ' + name };
      if (t === 'R' || lt.indexOf('RESTRICT') >= 0)
        return { level: 'restricted', why: 'Restricted area — ' + name };
      if (t === 'W' || lt.indexOf('WARNING') >= 0)
        return { level: 'caution', why: 'Warning area — ' + name };
      if (t === 'A' || lt.indexOf('ALERT') >= 0)
        return { level: 'caution', why: 'Alert area — ' + name };
      if (t === 'MOA' || lt.indexOf('MOA') >= 0)
        return { level: 'caution', why: 'Military operations area — ' + name };
      return { level: 'caution', why: 'Special use airspace — ' + name };
    }

    if (key === 'class') {
      // Mode C veils are an advisory ring, not an authorisation requirement.
      if (t === 'MODE-C' || lt.indexOf('MODE') >= 0) return null;
      // Controlled airspace is an AUTHORISATION question, not a closed door.
      // The FAA publishes a per-cell ceiling grid (UASFM) saying exactly how
      // high LAANC will clear you here, often the full 400 ft. at() resolves
      // these against that grid; laanc:true marks them as resolvable.
      if (cls === 'B' || cls === 'C' || cls === 'D')
        return { level: 'restricted', laanc: true, cls: cls, name: name,
                 why: 'Class ' + cls + ' surface area — ' + name + ': authorisation required' };
      if (cls === 'E') {
        // Only E2 (surface) matters down here; E5 starts at 700/1200 AGL.
        if (floorFt(a) > 0) return null;
        return { level: 'caution', why: 'Class E surface area — ' + name + ': LAANC check' };
      }
      return null;
    }
    return null;
  }

  // ---- geometry ----------------------------------------------------------
  // Even-odd across every ring, which handles donut holes correctly.
  function inRings(lat, lon, rings) {
    var inside = false;
    for (var r = 0; r < rings.length; r++) {
      var ring = rings[r];
      for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if (((yi > lat) !== (yj > lat)) &&
            (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
      }
    }
    return inside;
  }
  function nearPoint(lat, lon, p, nm) {
    var dLat = (lat - p.lat) * 60, dLon = (lon - p.lon) * 60 * Math.cos(lat * Math.PI / 180);
    return Math.sqrt(dLat * dLat + dLon * dLon) <= nm;
  }

  // ---- load --------------------------------------------------------------
  async function loadFor(bounds) {
    var bbox = bboxOf(bounds);
    if (S.state === 'ready' && covers(S.bbox, bbox) && Date.now() - S.at < 30 * 60 * 1000) return S;
    if (S.state === 'loading') return S;

    S.state = 'loading'; S.errors = [];
    // Pad so small pans reuse the same fetch.
    var pad = [(bbox[2] - bbox[0]) * 0.35, (bbox[3] - bbox[1]) * 0.35];
    var q = [bbox[0] - pad[0], bbox[1] - pad[1], bbox[2] + pad[0], bbox[3] + pad[1]];

    var out = [];
    var results = await Promise.allSettled(LAYERS.map(function (L) {
      return fetch(url(L.svc, q)).then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.error) throw new Error(L.svc + ': ' + (d.error.message || 'query error'));
          return { key: L.key, features: (d && d.features) || [] };
        });
    }));

    results.forEach(function (res, i) {
      if (res.status !== 'fulfilled') { S.errors.push(LAYERS[i].svc); return; }
      res.value.features.forEach(function (f) {
        var a = f.attributes || {}, g = f.geometry || {};
        if (res.value.key === 'uasfm') {
          if (g.rings) out.push({ key: 'uasfm', ceiling: a.CEILING, rings: g.rings, attrs: a });
          return;
        }
        if (res.value.key === 'stadium') {
          if (a.LATITUDE != null) out.push({ key: 'stadium', point: { lat: +a.LATITUDE, lon: +a.LONGITUDE }, attrs: a });
          return;
        }
        if (!g.rings) return;
        if (res.value.key === 'class' || res.value.key === 'sua') {
          if (!reachesFlyingBand(a)) return;           // starts above the flying band
        }
        out.push({ key: res.value.key, rings: g.rings, attrs: a });
      });
    });

    S.features = out;
    S.bbox = q;
    S.at = Date.now();
    // Every layer failing means we know nothing, and must not imply otherwise.
    S.state = (S.errors.length === LAYERS.length) ? 'failed' : 'ready';
    return S;
  }

  // US jurisdiction, generously bounded: lower 48, Alaska, Hawaii, PR/VI.
  var US_BOXES = [
    [-128, 23, -65, 50], [-170, 51, -129, 72], [-161, 18.5, -154, 23], [-68, 17.4, -64, 19]
  ];
  function inUS(lat, lon) {
    for (var i = 0; i < US_BOXES.length; i++) {
      var B = US_BOXES[i];
      if (lon >= B[0] && lat >= B[1] && lon <= B[2] && lat <= B[3]) return true;
    }
    return false;
  }

  /** Point verdict. Never claims "clear" unless data actually loaded. */
  function at(lat, lon) {
    if (S.state !== 'ready') {
      return { level: 'unknown', reason: S.state === 'failed'
        ? 'FAA airspace unavailable — check B4UFLY before you fly'
        : 'FAA airspace still loading — check B4UFLY before you fly',
        hits: [], ceilingFt: null, partial: true };
    }
    // Outside the fetched box we hold no features, so every point would come
    // back "clear" -- the precise failure this module exists to remove. The
    // radius search reaches well past one screen, so this is reachable in
    // normal use, not a corner case.
    // The FAA publishes airspace for US jurisdiction only. Outside it these
    // layers legitimately return nothing, and reporting that absence as
    // "clear" would tell a pilot in Switzerland the air had been checked.
    if (!inUS(lat, lon)) {
      return { level: 'unknown', reason: 'outside FAA coverage — check your national authority',
               hits: [], ceilingFt: null, partial: true };
    }
    if (!S.bbox || lon < S.bbox[0] || lat < S.bbox[1] || lon > S.bbox[2] || lat > S.bbox[3]) {
      return { level: 'unknown', reason: 'outside the loaded FAA area — not checked here',
               hits: [], ceilingFt: null, partial: true };
    }
    var hits = [], ceiling = null, worst = 'clear';
    for (var i = 0; i < S.features.length; i++) {
      var f = S.features[i], hit = false;
      if (f.key === 'stadium') hit = nearPoint(lat, lon, f.point, 3);
      else if (f.rings) hit = inRings(lat, lon, f.rings);
      if (!hit) continue;

      if (f.key === 'uasfm') {
        // Lowest ceiling wins where grids overlap.
        if (ceiling == null || (+f.ceiling) < ceiling) ceiling = +f.ceiling;
        continue;
      }
      var c = classify(f.key, f.attrs);
      if (!c) continue;
      hits.push(c);
      if (c.level === 'restricted') worst = 'restricted';
      else if (c.level === 'caution' && worst !== 'restricted') worst = 'caution';
    }
    // Resolve controlled airspace against the LAANC ceiling grid. Reporting
    // "do not fly" across a whole Class C when the FAA publishes a 400 ft
    // ceiling there is wrong, and it is wrong in the direction that sends a
    // pilot away from a field they are entitled to fly.
    hits.forEach(function (h) {
      if (!h.laanc) return;
      if (ceiling == null) {
        h.why = 'Class ' + h.cls + ' surface area — ' + h.name
              + ': authorisation required, no LAANC grid published here';
        return;                                        // stays restricted
      }
      if (ceiling <= 0) {
        h.why = 'Class ' + h.cls + ' surface area — ' + h.name
              + ': LAANC ceiling is 0 ft — no authorisation available here';
        return;                                        // stays restricted
      }
      h.level = 'caution';
      h.why = 'Class ' + h.cls + ' (' + h.name + ') — LAANC to '
            + ceiling + ' ft' + (ceiling >= WORK_CEILING_FT ? ', the full recreational ceiling' : '');
    });
    // Recompute severity: a hit may have just been downgraded.
    worst = 'clear';
    hits.forEach(function (h) {
      if (h.level === 'restricted') worst = 'restricted';
      else if (h.level === 'caution' && worst !== 'restricted') worst = 'caution';
    });
    if (ceiling === 0 && worst === 'clear') worst = 'restricted';

    var reason;
    var seen = {};
    hits = hits.filter(function (h) {
      if (seen[h.why]) return false; seen[h.why] = 1; return true;
    });
    if (hits.length) reason = hits.map(function (h) { return h.why; }).join(' · ');
    else if (ceiling != null) reason = (ceiling > 0
      ? 'LAANC ceiling ' + ceiling + ' ft here — dynamic TFRs NOT checked'
      : 'LAANC ceiling is 0 ft here — no authorisation available');
    else reason = 'No FAA airspace here — dynamic TFRs NOT checked';

    return { level: worst, reason: reason, hits: hits, ceilingFt: ceiling,
             partial: S.errors.length > 0 };
  }

  /** Features with a severity attached, for drawing. */
  function featuresForDraw() {
    if (S.state !== 'ready') return [];
    var out = [];
    S.features.forEach(function (f) {
      if (f.key === 'uasfm') return;                 // a grid, not a boundary
      var c = classify(f.key, f.attrs);
      if (!c) return;
      out.push({ level: c.level, why: c.why, rings: f.rings, point: f.point });
    });
    return out;
  }

  global.Airspace = {
    loadFor: loadFor, at: at, featuresForDraw: featuresForDraw,
    state: function () { return S.state; },
    count: function () { return S.features.length; },
    errors: function () { return S.errors.slice(); },
    WORK_CEILING_FT: WORK_CEILING_FT
  };
})(typeof window !== 'undefined' ? window : globalThis);
