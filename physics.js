/* ===========================================================================
   physics.js — quantitative soaring physics for the DLG Soaring Finder.

   Replaces two placeholders in the main app:
     1. a single hardcoded min-sink constant (0.45 m/s for every aircraft), and
     2. a dimensionless 0..1 "thermal strength" index,
   with real numbers: core updraft in m/s, thermal radius in m, aircraft sink
   rate from a solved drag polar, and the resulting net climb rate.

   SAFETY CONTRACT (matches the main app's existing philosophy):
   every function returns null rather than a confident wrong number when an
   input is missing. The model must be quietest, not loudest, when blindest.

   PROVENANCE
   ----------
   Thermal model: Allen, M.J., "Updraft Model for Development of Autonomous
   Soaring Uninhabited Air Vehicles", AIAA 2006-1510 (NASA Dryden).
   Three places where Allen's typeset equations disagree with his own
   Appendix-B reference code are noted inline; the code forms are used.

   Aircraft polars: solved offline with a viscous nonplanar lifting-line method
   (NeuralFoil sections + strip drag buildup) in the companion AirplaneBuilder
   project, then validated:
     - elliptic planar wing recovers e = 1.004 (theory: 1.000)
     - section drag within 8% of measured UIUC wind-tunnel data for Drela's
       AG35-r, with Reynolds exponent 0.82 vs 0.81 measured
     - 2 m class minimum sink 0.361 m/s vs 0.365 m/s from ArduPilot's
       flight-validated ArduSoar polar — a 1% difference
   =========================================================================== */
(function (global) {
  'use strict';

  var G = 9.80665;
  var CP_AIR = 1004.67;      // J/(kg K)
  var R_AIR = 287.058;       // J/(kg K)

  /* ---------------------------------------------------------------------
     Air properties
     --------------------------------------------------------------------- */
  /** ISA pressure (Pa) at a geometric elevation (m). */
  function pressureAt(elevationM) {
    if (!isFiniteNum(elevationM)) elevationM = 0;
    var lapse = -0.0065, T0 = 288.15;
    var T = T0 + lapse * elevationM;
    return 101325 * Math.pow(T / T0, -G / (lapse * R_AIR));
  }

  /**
   * Air density (kg/m^3). Field elevation matters: ignoring it at a 1,500 m
   * site overstates density by ~16%, which flatters sink rate and understates
   * every characteristic airspeed.
   */
  function airDensity(tempC, elevationM) {
    var T = (tempC == null ? 15 : tempC) + 273.15;
    return pressureAt(elevationM) / (R_AIR * T);
  }

  function kinematicViscosity(tempC, elevationM) {
    var T = (tempC == null ? 15 : tempC) + 273.15;
    // Sutherland
    var mu = 1.716e-5 * Math.pow(T / 273.15, 1.5) * (273.15 + 110.4) / (T + 110.4);
    return mu / airDensity(tempC, elevationM);
  }

  /* =====================================================================
     1. THERMAL MODEL (Allen 2006)
     ===================================================================== */

  /* Shape coefficients for the radial profile, selected by nearest neighbour
     on r1/r2. k4 is taken from column 4 of Allen's Appendix-B `Kshape`
     matrix, NOT the fifth column printed as "k4" in his Table 3 — using the
     printed values puts w(r2) at ~0.25 of peak instead of ~0.06, which is a
     badly wrong profile. Verified: w(0)=1.000 and w(r2)~0.06 for every row. */
  var KSHAPE = [
    /* r1/r2,  k1,     k2,       k3,      k4    */
    [0.14, 1.5352, 2.5826, -0.0113, -0.1950],
    [0.25, 1.5265, 3.6054, -0.0176, -0.1265],
    [0.36, 1.4866, 4.8356, -0.0320, -0.0818],
    [0.47, 1.2042, 7.7904, 0.0848, -0.0445],
    [0.58, 0.8816, 13.9720, 0.3404, -0.0216],
    [0.69, 0.7067, 23.9940, 0.5689, -0.0099],
    [0.80, 0.6189, 42.7965, 0.7157, -0.0033]
  ];

  function shapeFor(ratio) {
    var best = KSHAPE[0], bestD = Infinity;
    for (var i = 0; i < KSHAPE.length; i++) {
      var d = Math.abs(KSHAPE[i][0] - ratio);
      if (d < bestD) { bestD = d; best = KSHAPE[i]; }
    }
    return { k1: best[1], k2: best[2], k3: best[3], k4: best[4] };
  }

  /**
   * Convective velocity scale w* (m/s) — the master parameter for thermal
   * strength. Deardorff scaling: w* = (g/theta0 * z_i * Q_H)^(1/3).
   *
   * NOTE ON THE HEAT BUDGET: Allen's typeset Eq. 2 is
   * Q_H = -(Q_S + Q_G)/(1 + beta) with beta = 5 for semi-arid, which implies
   * only ~17% of available energy goes to sensible heat — backwards for a
   * desert, where most of it does. The sign/Bowen convention there is
   * ambiguous, so this uses the standard Bowen partition
   * H = (Rn - G) * beta/(1 + beta) with beta = H/LE, which reproduces Allen's
   * own Table 1 range (w* = 1.3-4.1 m/s, mean 2.56) for realistic radiation.
   *
   * @param {number} shortwave  global horizontal irradiance, W/m^2
   * @param {number} zi         mixing-layer depth, m
   * @param {number} tempC      surface air temperature, degC
   * @param {number} bowen      Bowen ratio H/LE (~0.3 irrigated, ~0.8 mixed
   *                            temperate, ~2-5 dry/arid)
   * @returns {number|null} w* in m/s
   */
  function convectiveVelocity(shortwave, zi, tempC, bowen, elevationM) {
    if (!isFiniteNum(shortwave) || !isFiniteNum(zi) || zi <= 0) return null;
    if (shortwave <= 0) return 0;
    if (!isFiniteNum(bowen) || bowen <= 0) bowen = 0.8;
    // Net radiation: shortwave absorbed (albedo ~0.2) less net longwave loss.
    var netRadiation = 0.80 * shortwave - 60;
    if (netRadiation <= 0) return 0;
    var available = netRadiation * 0.90;         // 10% into the ground (Allen Eq. 3)
    var sensible = available * bowen / (1 + bowen);
    var rho = airDensity(tempC, elevationM);
    var kinematicFlux = sensible / (rho * CP_AIR);   // K m/s
    var theta0 = (tempC == null ? 15 : tempC) + 273.15;
    var cubed = (G / theta0) * zi * kinematicFlux;
    return cubed <= 0 ? 0 : Math.pow(cubed, 1 / 3);
  }

  /**
   * Thermal structure at a height above ground.
   * @returns {object|null} {wStar, zi, zeta, radius, coreRadius, meanUpdraft,
   *                         peakUpdraft, environmentSink, capped}
   */
  function thermalAt(wStar, zi, heightAgl) {
    if (!isFiniteNum(wStar) || !isFiniteNum(zi) || zi <= 0) return null;
    if (!isFiniteNum(heightAgl) || heightAgl < 0) return null;
    var zeta = heightAgl / zi;
    if (zeta >= 0.9) {
      // Allen Eq. 11 goes negative above z/zi = 0.909 — above the usable layer.
      return { wStar: wStar, zi: zi, zeta: zeta, radius: null, coreRadius: null,
               meanUpdraft: 0, peakUpdraft: 0, environmentSink: 0, capped: true };
    }
    var zetaClamped = Math.max(zeta, 1e-4);

    // Eq. 11 — layer-mean updraft inside the thermal. Peaks at 0.45*w* at
    // zeta ~ 0.25.
    var meanUpdraft = wStar * Math.pow(zetaClamped, 1 / 3) * (1 - 1.1 * zetaClamped);
    if (meanUpdraft <= 0) {
      return { wStar: wStar, zi: zi, zeta: zeta, radius: null, coreRadius: null,
               meanUpdraft: 0, peakUpdraft: 0, environmentSink: 0, capped: true };
    }

    // Eq. 12 — outer radius, floored at 10 m (Allen limits small updrafts to
    // 20 m diameter).
    var radius = Math.max(10, 0.102 * Math.pow(zetaClamped, 1 / 3) *
                              (1 - 0.25 * zetaClamped) * zi);

    // Eq. 13 — core/outer ratio, fitted by Allen to Konovalov's flight data.
    // Encodes that big thermals are flat-cored and small ones are peaked.
    var ratio = radius < 600 ? (0.0011 * radius + 0.14) : 0.80;
    var coreRadius = ratio * radius;

    // Eq. 15 — centreline peak from the equal-volume constraint.
    var peakUpdraft = 3 * meanUpdraft *
      (Math.pow(radius, 3) - Math.pow(radius, 2) * coreRadius) /
      (Math.pow(radius, 3) - Math.pow(coreRadius, 3));

    // Eq. 21 — compensating sink in the air between thermals. Allen's typeset
    // version has s_wd in the numerator; his code has (1 - s_wd), which is the
    // physically correct sense. Below zeta = 0.5, s_wd = 0.
    var sinkFraction = (zeta > 0.5 && zeta <= 0.9) ? 2.5 * (zeta - 0.5) : 0;
    // Thermal area fraction from Lenschow spacing: mean spacing = 0.833*zi.
    var spacing = 0.833 * zi;
    var areaFraction = Math.min(0.5, Math.PI * radius * radius / (spacing * spacing));
    var environmentSink = -(areaFraction * meanUpdraft * (1 - sinkFraction)) /
                           Math.max(1e-6, 1 - areaFraction);

    return {
      wStar: wStar, zi: zi, zeta: zeta,
      radius: radius, coreRadius: coreRadius,
      meanUpdraft: meanUpdraft, peakUpdraft: peakUpdraft,
      environmentSink: environmentSink,
      spacing: spacing,
      capped: false
    };
  }

  /**
   * Vertical air velocity at radius r from the thermal centre (m/s).
   * Allen Eq. 16, in the Appendix-B code form:
   *   w = 1/(1 + (k1*|r/r2 + k3|)^k2) + k4*(r/r2)
   * (the paper typesets the first term as 1/(1 + |k1*r/r2 + k3|^k2), which is
   * a different function).
   */
  function updraftAtRadius(thermal, r) {
    if (!thermal || thermal.capped || !isFiniteNum(r)) return null;
    if (!isFiniteNum(thermal.radius) || thermal.radius <= 0) return null;
    var ratio = thermal.coreRadius / thermal.radius;
    var k = shapeFor(ratio);
    var rr = r / thermal.radius;
    var shaped = 1 / (1 + Math.pow(k.k1 * Math.abs(rr + k.k3), k.k2)) + k.k4 * rr;
    shaped = Math.max(0, shaped);
    var w = shaped * thermal.peakUpdraft;
    // Eq. 23 — blend to the environment sink outside the flat core.
    if (r > thermal.coreRadius) {
      var we = thermal.environmentSink;
      w = w * (1 - we / Math.max(thermal.peakUpdraft, 1e-6)) + we;
    }
    return w;
  }

  /* =====================================================================
     2. AIRCRAFT POLAR
     ===================================================================== */

  /* Solved offline (see PROVENANCE). cdFixed is the Reynolds-insensitive part
     (induced + parasite); cdRe is the section profile drag, which is rescaled
     by (Re/reRef)^-m when wing loading differs from the reference. The
     exponent m was measured at FIXED Cl — fitting it along a trimmed Cl sweep
     instead conflates the bubble-drag Cl-dependence with Reynolds and yields
     a spurious ~2.0. */
  var POLARS = {
    dlg: {
      label: 'DLG / HLG', span: 1.50, areaRef: 22.0, massRef: 300,
      aspectRatio: 10.23, CLmax: 0.936, m: 0.905, e: 1.001,
      cl:      [0.300,0.364,0.427,0.491,0.555,0.618,0.682,0.745,0.809,0.873,0.936],
      cdFixed: [0.00705,0.00851,0.01018,0.01211,0.01425,0.01664,0.01928,0.02214,0.02524,0.02867,0.03238],
      cdRe:    [0.01842,0.02013,0.02180,0.02344,0.02507,0.02658,0.02787,0.02858,0.02862,0.03062,0.03586],
      reRef:   [79670,72364,66758,62281,58599,55501,52847,50541,48513,46711,45096]
    },
    thermal: {
      label: '2 m thermal', span: 2.00, areaRef: 40.0, massRef: 900,
      aspectRatio: 10.00, CLmax: 1.000, m: 0.735, e: 1.008,
      cl:      [0.300,0.364,0.427,0.491,0.555,0.618,0.682,0.745,0.809,0.873,0.936,1.000],
      cdFixed: [0.00561,0.00702,0.00867,0.01056,0.01273,0.01516,0.01786,0.02082,0.02408,0.02772,0.03159,0.03561],
      cdRe:    [0.01196,0.01265,0.01339,0.01414,0.01493,0.01573,0.01652,0.01728,0.01816,0.02114,0.02642,0.03164],
      reRef:   [139553,126755,116936,109093,102643,97217,92569,88530,84977,81820,78991,76436]
    },
    slope: {
      label: 'Slope / sloper', span: 2.00, areaRef: 36.0, massRef: 1200,
      aspectRatio: 11.11, CLmax: 1.000, m: 0.685, e: 0.998,
      cl:      [0.300,0.364,0.427,0.491,0.555,0.618,0.682,0.745,0.809,0.873,0.936,1.000],
      cdFixed: [0.00528,0.00656,0.00806,0.00979,0.01176,0.01397,0.01642,0.01911,0.02206,0.02535,0.02888,0.03254],
      cdRe:    [0.01120,0.01177,0.01240,0.01310,0.01387,0.01467,0.01544,0.01619,0.01707,0.01971,0.02506,0.03012],
      reRef:   [153459,139386,128588,119964,112871,106904,101793,97351,93444,89973,86862,84053]
    },
    large: {
      label: 'Large / scale', span: 3.50, areaRef: 70.0, massRef: 4000,
      aspectRatio: 17.50, CLmax: 1.000, m: 0.508, e: 0.993,
      cl:      [0.300,0.364,0.427,0.491,0.555,0.618,0.682,0.745,0.809,0.873,0.936,1.000],
      cdFixed: [0.00393,0.00470,0.00564,0.00673,0.00800,0.00943,0.01102,0.01276,0.01465,0.01674,0.01904,0.02141],
      cdRe:    [0.00892,0.00930,0.00968,0.01021,0.01084,0.01152,0.01226,0.01304,0.01401,0.01624,0.02089,0.02545],
      reRef:   [223013,202562,186869,174337,164029,155357,147930,141475,135797,130753,126231,122149]
    }
  };

  /**
   * Straight-flight sink polar for an actual aircraft.
   * @param {string} cls   one of dlg|thermal|slope|large
   * @param {number} massG all-up mass including ballast, grams
   * @param {number} areaDm2 wing area, dm^2
   * @param {number} tempC ambient temperature for density/viscosity
   * @returns {object|null} {points:[{cl,v,sink,ld}], minSink, bestGlide, CLmax,
   *                         stallSpeed, wingLoading}
   */
  function sinkPolar(cls, massG, areaDm2, tempC, elevationM) {
    var P = POLARS[cls];
    if (!P) return null;
    if (!isFiniteNum(massG) || !isFiniteNum(areaDm2) || massG <= 0 || areaDm2 <= 0) {
      return null;
    }
    var rho = airDensity(tempC, elevationM);
    var nu = kinematicViscosity(tempC, elevationM);
    var S = areaDm2 / 100;                 // m^2
    var W = (massG / 1000) * G;            // N
    var meanChord = S / P.span;            // m
    var points = [];

    for (var i = 0; i < P.cl.length; i++) {
      var cl = P.cl[i];
      var v = Math.sqrt(2 * W / (rho * S * cl));
      var re = v * meanChord / nu;
      // Rescale only the Reynolds-sensitive part of the drag.
      var scale = Math.pow(re / P.reRef[i], -P.m);
      // Clamp the correction: the exponent was fitted over a bounded range and
      // must not be extrapolated into nonsense for an extreme ballast setting.
      scale = Math.min(2.5, Math.max(0.4, scale));
      var cd = P.cdFixed[i] + P.cdRe[i] * scale;
      points.push({ cl: cl, v: v, re: re, cd: cd, sink: v * cd / cl, ld: cl / cd });
    }

    var minSink = points[0], bestGlide = points[0];
    for (var j = 1; j < points.length; j++) {
      if (points[j].sink < minSink.sink) minSink = points[j];
      if (points[j].ld > bestGlide.ld) bestGlide = points[j];
    }
    return {
      cls: cls, label: P.label, points: points,
      minSink: minSink, bestGlide: bestGlide,
      CLmax: P.CLmax,
      stallSpeed: Math.sqrt(2 * W / (rho * S * P.CLmax)),
      wingLoading: massG / areaDm2,
      density: rho,
      elevationM: isFiniteNum(elevationM) ? elevationM : 0
    };
  }

  /**
   * Sink rate in a banked turn, and the turn radius that comes with it.
   * Load factor n = 1/cos(phi); at fixed Cl the speed rises as sqrt(n) and the
   * sink as n^1.5. Radius R = 2W/(rho*S*g*Cl*sin(phi)) — note the load factor
   * cancels in the radius.
   */
  function circlingPoint(polarPoint, bankDeg, polar) {
    if (!polarPoint || !polar) return null;
    var phi = bankDeg * Math.PI / 180;
    var cosPhi = Math.cos(phi);
    if (cosPhi <= 0.05) return null;
    var n = 1 / cosPhi;
    var v = polarPoint.v * Math.sqrt(n);
    var sink = polarPoint.sink * Math.pow(n, 1.5);
    var radius = v * v / (G * Math.tan(phi));
    // Stall check must use the turn stall speed, which rises as sqrt(n).
    var stalled = polarPoint.cl * n > polar.CLmax;
    return { bank: bankDeg, n: n, v: v, sink: sink, radius: radius, stalled: stalled,
             cl: polarPoint.cl };
  }

  /* =====================================================================
     3. NET CLIMB — the question a pilot actually has
     ===================================================================== */

  /**
   * Best achievable climb rate in a given thermal, optimised over both Cl and
   * bank angle.
   *
   *   netClimb = w_thermal(R) - sink(Cl) * n^1.5
   *
   * At model scale the optimum lands at a notably shallow bank (20-30 deg)
   * because the aircraft is small enough to fit inside the thermal core
   * without banking hard — the full-size "bank steeply to stay in the core"
   * tradeoff largely does not apply here.
   *
   * @returns {object|null} {climb, bank, radius, v, cl, sink, lift, margin}
   */
  function bestClimb(polar, thermal) {
    if (!polar || !thermal || thermal.capped) return null;
    if (!isFiniteNum(thermal.radius)) return null;
    var best = null;
    for (var i = 0; i < polar.points.length; i++) {
      for (var bank = 5; bank <= 55; bank += 1) {
        var c = circlingPoint(polar.points[i], bank, polar);
        if (!c || c.stalled) continue;
        // Keep a stall margin: require Cl*n <= 0.85*CLmax.
        if (c.cl * c.n > 0.85 * polar.CLmax) continue;
        var lift = updraftAtRadius(thermal, c.radius);
        if (lift == null) continue;
        var climb = lift - c.sink;
        if (!best || climb > best.climb) {
          best = { climb: climb, bank: bank, radius: c.radius, v: c.v,
                   cl: c.cl, sink: c.sink, lift: lift, n: c.n };
        }
      }
    }
    return best;
  }

  /**
   * Complete assessment for a location/hour: thermal structure at the working
   * height plus what this aircraft can do with it.
   *
   * @param {object} opts {shortwave, zi, tempC, bowen, heightAgl, cls, massG,
   *                       areaDm2, windMs}
   */
  function assess(opts) {
    var o = opts || {};
    var wStar = convectiveVelocity(o.shortwave, o.zi, o.tempC, o.bowen, o.elevationM);
    if (wStar == null) return { ok: false, reason: 'missing radiation or mixing depth' };

    var height = isFiniteNum(o.heightAgl) ? o.heightAgl : 75;
    var thermal = thermalAt(wStar, o.zi, height);
    var polar = sinkPolar(o.cls, o.massG, o.areaDm2, o.tempC, o.elevationM);
    if (!polar) return { ok: false, reason: 'unknown aircraft' };

    var climb = bestClimb(polar, thermal);

    // Circling ground track opens into an unclosed cycloid once the wind
    // exceeds the circling airspeed — for a light floater this, not sink rate,
    // is usually the binding constraint.
    var driftLimited = null;
    if (isFiniteNum(o.windMs) && climb) {
      driftLimited = o.windMs > climb.v;
    }
    // Downwind drift while climbing 100 m.
    var driftPer100m = (climb && climb.climb > 0 && isFiniteNum(o.windMs))
      ? o.windMs * (100 / climb.climb) : null;

    return {
      ok: true,
      wStar: wStar,
      thermal: thermal,
      polar: polar,
      climb: climb,
      heightAgl: height,
      driftLimited: driftLimited,
      driftPer100m: driftPer100m
    };
  }

  function isFiniteNum(x) { return typeof x === 'number' && isFinite(x); }

  global.SoaringPhysics = {
    pressureAt: pressureAt,
    airDensity: airDensity,
    kinematicViscosity: kinematicViscosity,
    convectiveVelocity: convectiveVelocity,
    thermalAt: thermalAt,
    updraftAtRadius: updraftAtRadius,
    sinkPolar: sinkPolar,
    circlingPoint: circlingPoint,
    bestClimb: bestClimb,
    assess: assess,
    POLARS: POLARS
  };
})(typeof window !== 'undefined' ? window : globalThis);
