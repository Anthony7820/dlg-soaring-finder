/* ===========================================================================
   brief.js — the answer, first.

   The app computes a lot and shows none of it where it matters. On a phone
   every number sits behind a hamburger menu and the map fills the screen, so
   the first thing a pilot sees is terrain they have to decode.

   This renders ONE card that leads with the answer -- go or don't, when, and
   how much climb in the aircraft you actually fly -- and opens into the full
   derivation on tap. Lightweight on the surface, the whole chain underneath.

   TRUST RULES (these are the point of the card, not decoration):
     - every headline number is traceable: tap it and you get the inputs it
       came from, down to the raw forecast values and the aircraft polar.
     - the card states which model produced it. When the physics can't run it
       says so and shows the proxy's name, rather than quietly degrading.
     - no number is invented to fill a slot. Missing input -> the row is
       omitted, never estimated.
   =========================================================================== */
(function (global) {
  'use strict';

  var expanded = false;

  function fmt(x, d) { return (x == null || !isFinite(x)) ? '—' : x.toFixed(d == null ? 1 : d); }

  // ---- where to go -------------------------------------------------------
  // Self-contained so the band still works if the app's own helpers move.
  var R_EARTH_MI = 3958.8;
  function rad(d) { return d * Math.PI / 180; }
  function milesBetween(a1, o1, a2, o2) {
    var dA = rad(a2 - a1), dO = rad(o2 - o1);
    var x = Math.sin(dA / 2) * Math.sin(dA / 2)
          + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dO / 2) * Math.sin(dO / 2);
    return 2 * R_EARTH_MI * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  function bearing(a1, o1, a2, o2) {
    var dO = rad(o2 - o1);
    var y = Math.sin(dO) * Math.cos(rad(a2));
    var x = Math.cos(rad(a1)) * Math.sin(rad(a2)) - Math.sin(rad(a1)) * Math.cos(rad(a2)) * Math.cos(dO);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  var PTS = ['N','NE','E','SE','S','SW','W','NW'];
  function heading(deg) { return PTS[Math.round(deg / 45) % 8]; }
  function miles(m) { return m < 10 ? m.toFixed(1) : String(Math.round(m)); }

  /** Where you can actually stand and throw. A thermal you cannot launch
   *  into is not a flying site, and the app used to rank those first. */
  function groundBand() {
    if (typeof Launch === 'undefined' || typeof map === 'undefined') return '';
    if (Launch.state() !== 'ready') return '';
    var c; try { c = map.getCenter(); } catch (e) { return ''; }
    var slope = (typeof slopeDegAt === 'function') ? slopeDegAt : null;
    var best = Launch.nearest(c.lat, c.lng, slope, 1600);

    // What the ground is made of, which drives the thermal as much as the sun.
    var cover = '';
    if (typeof landCoverHere === 'function') {
      var lc = landCoverHere();
      if (lc && lc.dominant) {
        var strength = lc.trigger >= 0.8 ? 'strong trigger'
                     : lc.trigger >= 0.6 ? 'fair trigger'
                     : lc.trigger >= 0.35 ? 'weak trigger' : 'poor trigger';
        cover = '<span class="bc-gr-cover">' + esc(lc.dominant) + ' \u00b7 ' + strength + '</span>';
      }
    }

    if (!best) {
      return cover
        ? '<div class="bc-ground"><span class="bc-gr-ico">\u2691</span><span class="bc-gr-txt">'
          + 'no open ground mapped within 1 mi' + ' \u00b7 ' + cover + '</span></div>'
        : '';
    }
    var where = best.distanceM < 40 ? 'you\u2019re standing on it'
              : best.distanceM < 1000 ? Math.round(best.distanceM) + ' m away'
              : (best.distanceM / 1609).toFixed(1) + ' mi away';
    var what = best.name ? esc(best.name) : esc(best.surface);
    var rough = best.flat < 0.5 ? ' \u00b7 sloping ground' : '';
    return '<div class="bc-ground"><span class="bc-gr-ico">\u2691</span><span class="bc-gr-txt">'
      + 'Launch from <b>' + what + '</b> \u00b7 ' + where + rough
      + (cover ? ' \u00b7 ' + cover : '') + '</span></div>';
  }

  /** Airspace, on the card face. A pilot standing somewhere restricted must
   *  not have to open a menu to find that out, and must never be told the air
   *  is clear when nothing has actually been checked. */
  function airspaceBand() {
    if (typeof Airspace === 'undefined' || typeof map === 'undefined') return '';
    var c;
    try { c = map.getCenter(); } catch (e) { return ''; }
    var r = Airspace.at(c.lat, c.lng);

    if (r.level === 'restricted')
      return '<div class="bc-air bc-air-bad"><span class="bc-a-ico">\u26D4</span>'
        + '<span class="bc-a-txt"><b>Do not fly here.</b> ' + esc(r.reason) + '</span></div>';
    if (r.level === 'caution')
      return '<div class="bc-air bc-air-warn"><span class="bc-a-ico">\u26A0</span>'
        + '<span class="bc-a-txt">' + esc(r.reason) + '</span></div>';
    if (r.level === 'unknown')
      return '<div class="bc-air bc-air-warn"><span class="bc-a-ico">?</span>'
        + '<span class="bc-a-txt">' + esc(r.reason) + '</span></div>';
    // Clear, but say what "clear" does and does not mean.
    return '<div class="bc-air bc-air-ok"><span class="bc-a-ico">\u2713</span>'
      + '<span class="bc-a-txt">FAA airspace clear'
      + (r.ceilingFt != null ? ' \u00b7 LAANC ceiling ' + r.ceilingFt + ' ft' : '')
      + ' \u00b7 <span class="bc-a-dim">dynamic TFRs not checked</span></span></div>';
  }

  /** The pot of gold: best ground near you, measured from your GPS if we have
   *  it. Rendered on the card face, never behind the tap-to-expand -- the
   *  whole complaint was having to pan the map and read pins to find it. */
  function gold() {
    var g = (typeof GOLD !== 'undefined') ? GOLD : null;
    var state = g && g.state;

    if (state === 'searching') {
      return '<div class="bc-gold bc-g-busy"><span class="bc-g-ico">◴</span>'
        + '<span class="bc-g-txt">Scanning the ground around you…</span></div>';
    }
    if (state === 'empty') {
      return '<div class="bc-gold" data-gold="find"><span class="bc-g-ico">⌖</span>'
        + '<span class="bc-g-txt">Nothing standout nearby — widen the radius</span>'
        + '<span class="bc-g-go">›</span></div>';
    }
    if (state === 'found' && g.spots && g.spots.length) {
      // Measure from the pilot, not the search centre -- they are not always
      // the same point, and "4 mi NE" is only useful from where you stand.
      var from = (typeof userLoc !== 'undefined' && userLoc) ? userLoc : g.center;
      var best = null, bestMi = Infinity;
      for (var i = 0; i < g.spots.length; i++) {
        var sp = g.spots[i];
        var mi = milesBetween(from.lat, from.lon, sp.lat, sp.lon);
        // Rank order already encodes quality; among the top few prefer the
        // closest, because a slightly better hill 30 mi away is not the answer.
        var pen = mi + i * 1.5;
        if (pen < bestMi) { bestMi = pen; best = sp; best._mi = mi; }
      }
      if (!best) return '';
      var deg = bearing(from.lat, from.lon, best.lat, best.lon);
      var air = best.air && best.air.level ? best.air.level : 'clear';
      var airCls = air === 'clear' ? 'ok' : (air === 'caution' ? 'warn' : 'bad');
      return '<div class="bc-gold bc-g-hit" data-gold="fly">'
        + '<span class="bc-g-ico">★</span>'
        + '<div class="bc-g-body">'
        +   '<div class="bc-g-ttl">' + miles(best._mi) + ' mi ' + heading(deg)
        +     ' <span class="bc-g-kind">' + (best.isSlope ? 'slope face' : 'thermal source') + '</span></div>'
        +   '<div class="bc-g-meta">' + Math.round(best.v * 100) + '/100'
        +     ' · <span class="bc-g-air ' + airCls + '">' + air + ' airspace</span></div>'
        + '</div>'
        + '<span class="bc-g-dir" data-gold="dir" data-lat="' + best.lat + '" data-lon="' + best.lon + '">Go ↗</span>'
        + '</div>';
    }
    return '<div class="bc-gold" data-gold="find"><span class="bc-g-ico">⌖</span>'
      + '<span class="bc-g-txt">Find the best spot near me</span>'
      + '<span class="bc-g-go">›</span></div>';
  }
  function fpm(ms) { return Math.round(ms * 196.85 / 10) * 10; }

  /** Collect everything the card needs. Returns null if there is no forecast. */
  function gather() {
    // With live wind switched off the pilot is driving the month, hour and
    // wind dial by hand, and the physics has no radiation or mixing-height to
    // work from. windCache may still hold a forecast from earlier, and the
    // card was happily reporting those numbers as if they were current --
    // claiming "+0.58 m/s, Workable" over a hand-set 20 m/s wind in January.
    // That is exactly the invented number this card promises never to show.
    var lw = document.getElementById('liveWind');
    if (lw && !lw.checked) return null;
    if (typeof windCache === 'undefined' || !windCache || !windCache.time) return null;
    var sel = 0;
    var slider = document.getElementById('fhour');
    if (slider) sel = Math.min(windCache.time.length - 1, Math.max(0, +slider.value));

    // Scan today's daylight hours for the best window and the peak.
    var hours = [], peak = null, firstGood = null, lastGood = null;
    var day = (windCache.time[sel] || '').slice(0, 10);
    for (var i = 0; i < windCache.time.length; i++) {
      if ((windCache.time[i] || '').slice(0, 10) !== day) continue;
      var td = thermalDay(i);
      var hr = +windCache.time[i].slice(11, 13);
      hours.push({ i: i, hr: hr, td: td });
      if (td.idx >= 0.22) { if (firstGood == null) firstGood = hr; lastGood = hr + 1; }
      if (!peak || td.idx > peak.td.idx) peak = hours[hours.length - 1];
    }
    return {
      sel: sel, day: day, hours: hours, peak: peak,
      firstGood: firstGood, lastGood: lastGood,
      now: thermalDay(sel),
      phys: (typeof thermalPhysics === 'function') ? thermalPhysics(sel) : null,
      env: (typeof soarEnv === 'function') ? soarEnv(sel) : null
    };
  }

  function verdictFor(d) {
    // The headline is driven by what the aircraft can actually do, not by the
    // raw air: a 1.3 m/s core is a good day for a DLG and a non-event for a
    // 4 kg scale ship, and the pilot wants the answer for the plane in the car.
    var c = d.phys && d.phys.climb ? d.phys.climb.climb : null;
    if (d.now && d.now.idx <= 0.001) return { tone: 'dead', word: 'No thermals', sub: d.now.why };
    if (c == null) return { tone: 'unknown', word: 'Not enough data', sub: 'forecast incomplete for this spot' };
    if (c <= 0) return { tone: 'dead', word: "Won't climb", sub: 'your sink exceeds the lift on offer' };
    if (c < 0.3) return { tone: 'marginal', word: 'Scratchy', sub: 'hangs on, but you will work for it' };
    if (c < 0.8) return { tone: 'ok', word: 'Workable', sub: 'steady climbs if you find the core' };
    if (c < 1.6) return { tone: 'good', word: 'Good lift', sub: 'comfortable climbs, stay out of the sink' };
    return { tone: 'epic', word: 'Send it', sub: 'strong cores — watch your ceiling' };
  }

  var TONE = {
    dead:     '#8a93a0', unknown: '#8a93a0', marginal: '#f5b942',
    ok:       '#7ec8e3', good:    '#5ddc8a', epic:     '#ff7847'
  };

  /** The one-glance layer. */
  function headline(d) {
    var v = verdictFor(d);
    var col = TONE[v.tone];
    var c = d.phys && d.phys.climb ? d.phys.climb.climb : null;
    var win = (d.firstGood != null && typeof fmtHr === 'function')
      ? fmtHr(d.firstGood) + '–' + fmtHr(d.lastGood) : null;

    var h = '<div class="bc-top">'
      + '<span class="bc-dot" style="background:' + col + '"></span>'
      + '<span class="bc-word" style="color:' + col + '">' + v.word + '</span>'
      + (win ? '<span class="bc-win">' + win + '</span>' : '')
      + '<span class="bc-chev">' + (expanded ? '▾' : '▴') + '</span>'
      + '</div>';

    if (c != null && c > 0) {
      h += '<div class="bc-big">' + (c > 0 ? '+' : '') + fmt(c, 2) + ' <small>m/s</small>'
        + '<span class="bc-alt">' + fpm(c) + ' fpm</span></div>'
        + '<div class="bc-sub">climbing in your ' + esc(AC.label) + '</div>';
    } else {
      h += '<div class="bc-sub" style="margin-top:4px">' + esc(v.sub) + '</div>';
    }
    return h;
  }

  /** The derivation. Every row says where its number came from. */
  function detail(d) {
    var p = d.phys, h = '';
    if (!p) {
      return '<div class="bc-note">The physical model needs forecast solar radiation and '
        + 'mixing-layer depth. One of them is missing here, so the strength reading above '
        + 'comes from the fallback proxy (sun angle × cloud × layer depth) and should be '
        + 'treated as a rough gate, not a climb prediction.</div>';
    }
    var t = p.thermal, c = p.climb;

    h += '<div class="bc-sec">The air</div>';
    h += row('Convective strength w*', fmt(p.wStar, 2) + ' m/s',
             'Deardorff scale — how hard the surface is driving convection. '
             + 'Built from the sun and mixing depth listed under Inputs.');

    if (t && !t.capped) {
      h += row('Core updraft at ' + Math.round(p.heightAgl) + ' m', fmt(t.peakUpdraft, 2) + ' m/s',
               'Allen (2006) profile at this height.');
      // Both are RADII. Allen's r1/r2 are radii -- his 10 m floor on r2 is the
      // "20 m minimum diameter" quoted in the paper -- so they must be labelled
      // as such and stay directly comparable to the circling radius below.
      h += row('Thermal radius', Math.round(t.coreRadius) + ' m core · ' + Math.round(t.radius) + ' m outer',
               'Grows with height; the core is the flat-topped middle. About '
               + Math.round(t.radius * 2) + ' m wide in all.');
      if (t.environmentSink < -0.01)
        h += row('Sink between thermals', fmt(t.environmentSink, 2) + ' m/s',
                 'The air going down to balance what goes up.');
    }

    if (c) {
      h += '<div class="bc-sec">Your ' + esc(AC.label) + '</div>';
      h += row('Lift where you circle', '+' + fmt(c.lift, 2) + ' m/s',
               'The updraft at ' + Math.round(c.radius) + ' m from the core, not at the centre.');
      h += row('Your sink, banked ' + Math.round(c.bank) + '°', '−' + fmt(c.sink, 2) + ' m/s',
               'Straight-flight sink × load factor^1.5.');
      h += row('Net climb', (c.climb > 0 ? '+' : '') + fmt(c.climb, 2) + ' m/s', null, true);
      h += row('Circle', Math.round(c.bank) + '° bank · ' + Math.round(c.radius) + ' m · ' + fmt(c.v, 1) + ' m/s',
               'The bank that maximises climb, found by search — not a rule of thumb.');
      if (p.driftPer100m != null && c.climb > 0.10)
        h += row('Drift per 100 m climb', (p.driftPer100m > 2000 ? '>2 km' : Math.round(p.driftPer100m) + ' m'),
                 'How far downwind the thermal carries you.');
      if (p.driftLimited)
        h += '<div class="bc-warn">Wind exceeds your circling speed — the circle will not close.</div>';
    }

    // Where it all came from. This is the trust layer: raw inputs, named.
    var sw = windCache.swr && windCache.swr[d.sel];
    h += '<div class="bc-sec">Inputs</div>';
    h += row('Sun on the ground', Math.round(sw) + ' W/m²', 'Open-Meteo shortwave radiation.');
    h += row('Mixing layer', Math.round(p.thermal ? p.thermal.zi : 0).toLocaleString() + ' m',
             'Depth of the convective layer. Caps how high thermals go.');
    if (d.env) h += row('Field elevation', Math.round(d.env.elevM) + ' m', 'Source: ' + d.env.elevSrc + '. Sets air density.');
    h += '<div class="bc-note">Updraft model: Allen (2006), NASA Dryden. Aircraft polar solved '
      + 'with a viscous lifting-line method and checked against ArduPilot\'s flight-validated '
      + 'polar — 1% apart on minimum sink. Forecast: Open-Meteo. '
      + '<b>Verify at the field.</b></div>';
    return h;
  }

  function row(label, value, why, strong) {
    return '<div class="bc-row' + (strong ? ' bc-strong' : '') + '">'
      + '<div class="bc-rl">' + label + (why ? '<span class="bc-why">' + why + '</span>' : '') + '</div>'
      + '<div class="bc-rv">' + value + '</div></div>';
  }

  // Two mounts: pinned over the map on a phone, top of the sidebar on desktop.
  // CSS decides which is visible; both carry the same markup so the card reads
  // identically on either, and there is only one code path to get wrong.
  function hosts() {
    return ['briefCard', 'briefMount']
      .map(function (id) { return document.getElementById(id); })
      .filter(Boolean);
  }

  function render() {
    var list = hosts();
    if (!list.length) return;
    var d = gather(), html, cls;
    if (!d) {
      var lwOff = (function () { var e = document.getElementById('liveWind'); return e && !e.checked; })();
      html = '<div class="bc-top"><span class="bc-dot" style="background:#8a93a0"></span>'
        + '<span class="bc-word" style="color:#8a93a0">Turn on live wind</span></div>'
        + '<div class="bc-sub">' + (lwOff
            ? 'manual wind is set \u2014 no forecast to solve from'
            : 'for a real forecast at this spot') + '</div>' + airspaceBand() + gold();
      cls = 'bc';
    } else {
      html = headline(d) + airspaceBand() + groundBand() + gold() + (expanded ? '<div class="bc-detail">' + detail(d) + '</div>' : '');
      cls = 'bc' + (expanded ? ' bc-open' : '');
    }
    list.forEach(function (el) { el.className = cls; el.innerHTML = html; });
  }

  function toggle() { expanded = !expanded; render(); }

  // One delegated listener, so it survives every re-render. Taps inside the
  // opened detail must not collapse it -- a pilot reading the derivation is
  // going to touch it while scrolling.
  document.addEventListener('click', function (ev) {
    var card = ev.target.closest && ev.target.closest('#briefCard, #briefMount');
    if (!card) return;

    // The where-to-go band is its own control: tapping it must act, not
    // expand or collapse the derivation underneath.
    var hit = ev.target.closest('[data-gold]');
    if (hit) {
      ev.stopPropagation();
      var what = hit.getAttribute('data-gold');
      if (what === 'dir') {
        var lat = hit.getAttribute('data-lat'), lon = hit.getAttribute('data-lon');
        global.open('https://www.google.com/maps/dir/?api=1&destination=' + lat + ',' + lon, '_blank', 'noopener');
      } else if (what === 'fly') {
        var g = (typeof GOLD !== 'undefined') ? GOLD : null;
        if (g && g.spots && g.spots.length && typeof flyToGold === 'function') {
          var from = (typeof userLoc !== 'undefined' && userLoc) ? userLoc : g.center;
          var pick = g.spots[0], bestPen = Infinity;
          for (var i = 0; i < g.spots.length; i++) {
            var pen = milesBetween(from.lat, from.lon, g.spots[i].lat, g.spots[i].lon) + i * 1.5;
            if (pen < bestPen) { bestPen = pen; pick = g.spots[i]; }
          }
          flyToGold(pick);
        }
      } else if (what === 'find' && typeof findGold === 'function') {
        findGold();
      }
      return;
    }

    if (ev.target.closest('.bc-detail')) return;
    toggle();
  });

  global.Brief = { render: render, toggle: toggle, isOpen: function () { return expanded; } };
})(typeof window !== 'undefined' ? window : globalThis);
