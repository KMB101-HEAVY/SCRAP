// ==UserScript==
// @name         GeoFS 787 MCP (standalone all-in-one)
// @namespace    geofs-787-mcp3d
// @version      4.6.0
// @description  787 glareshield (MCP, twin EFIS + MFD control units, twin warning panels), gear/autobrake and standby instrument in 3D, locked to the cockpit like the 787 overhead.
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @match        https://*.geo-fs.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
/* Setup: cockpit view > "787 MCP" > Align. Click a panel to select it, drag it or its dots 1-4, then Lock.
 * Knobs: drag right / click right half / wheel up = +. Drag left / click left half / wheel down = -. Shift = x10.
 * Ctrl+Alt+M shows / hides. */
(function () {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), D2R = Math.PI / 180;
  const wrap = d => ((d % 360) + 540) % 360 - 180, norm = d => ((d % 360) + 360) % 360;
  const V = () => (window.geofs && geofs.animation && geofs.animation.values) || {};
  const inst = () => (window.geofs && geofs.aircraft && geofs.aircraft.instance) || null;
  const AP = () => (window.geofs && geofs.autopilot) || (window.controls && controls.autopilot) || null;
  const scene = () => { try { return geofs.api.viewer.scene; } catch (e) { return null; } };
  const onGround = () => !!(inst() && inst().groundContact);
  const hdgNow = () => +(V().heading360 !== undefined ? V().heading360 : V().heading) || 0;
  const kias = () => +V().kias || 0, altNow = () => +V().altitude || 0, gsKt = () => +V().groundSpeedKnt || kias();
  const radio = () => {           // radio altitude in feet, wheels to ground
    const v = V();
    try { const cp = inst().collisionPoints, r = v.altitude - v.groundElevationFeet + cp[cp.length - 2].worldPosition[2] * 3.28084; if (isFinite(r)) return r; } catch (e) {}
    return isFinite(+v.haglFeet) ? +v.haglFeet : 9999;
  };
  const powered = () => {         // the 787 overhead's buses (battery, ext pwr, generators); always on without it
    try { return !window.g787ovhd || !g787ovhd.powered || !!g787ovhd.powered(); } catch (e) { return true; }
  };
  function toast(text) {          // .oh-popup text is what the glass cockpit copies to EICAS
    const d = document.createElement('div');
    d.className = 'oh-popup'; d.textContent = text;
    d.style.cssText = 'position:fixed;left:50%;top:16%;transform:translateX(-50%);z-index:999999;background:#000d;color:#ffae1a;padding:5px 12px;font:13px Arial;pointer-events:none';
    document.body.appendChild(d); setTimeout(() => d.remove(), 2200);
  }
  if (window.__g787mcp3d || window.__g787core || document.getElementById('geofs-mcp-container')) { toast('REMOVE THE OLD MCP SCRIPTS AND MCP PANEL, THEN RELOAD'); return; }
  window.__g787mcp3d = window.__g787core = true;

  const KEY = 'g787-mcp-v4';
  let cfg = { shown: true, night: 'auto', force: false, p: {}, sel: 'L', pages: { L: 'cdu', R: 'cdu' }, loc: {}, altn: false, abrk: 1,
    efis: { L: { mins: 200, baro: 1013, std: false }, R: { mins: 200, baro: 1013, std: false } }, sbaro: 1013, sin: false };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(KEY))); } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} };
  const is787 = () => { const a = inst(); return !!a && (cfg.force || /787|dreamliner|b78/i.test([(a.aircraftRecord || {}).name, (a.definition || {}).name, a.name].join(' '))); };

  /* ================= autoflight ================= */
  const s = { apL: false, apR: false, fdL: true, fdR: true, armL: false, armR: false, at: false, thr: 'SPD', lat: 'SEL', vert: 'ALT', locArm: false, gsArm: false,
    ias: 250, mach: 0.82, useMach: false, hdg: 0, holdHdg: 0, alt: 10000, holdAlt: 0, altStep: 100, vs: 0, fpa: 0, useFpa: false, trk: false, bank: 'AUTO', flare: false, land: '' };
  const BANKS = ['AUTO', '5', '10', '15', '20', '25'];
  const engaged = () => s.apL || s.apR;
  let lastGsErr = null, thrCmd = null, ils = null, wp = 0, track = null, lastPos = null, lastKias = null, accel = 0, vsSign = 1, wrongFor = 0, tdAt = 0, flash = {};
  const alerts = { warn: '', caution: '' };
  const raise = (k, t) => { alerts[k] = t; toast(t); };

  /* ---- GeoFS autopilot adapter (old and new API names) ---- */
  const FIELD = { hdg: ['course', 'heading', 'setCourse', 'setHeading'], alt: ['altitude', 'altitude', 'setAltitude'], vs: ['verticalSpeed', 'climbrate', 'setVerticalSpeed', 'setClimbrate'], spd: ['speed', 'kias', 'setSpeed', 'setKias'] };
  const apRead = (ap, k) => { const [n, o] = FIELD[k]; const v = ap.values && ap.values[n] !== undefined ? ap.values[n] : ap[o]; return v === undefined ? undefined : +v; };
  const seen = {};
  function apWrite(ap, k, val) {
    const [, o, ...fns] = FIELD[k];
    try { const f = fns.find(n => typeof ap[n] === 'function'); if (f) ap[f](val); else ap[o] = val; } catch (e) {}
    seen[k] = apRead(ap, k);
  }
  let apSeenOn = false;
  function apPower(on) {
    const ap = AP(); if (!ap) return;
    if (on) { hookUpdate(ap); ap.turnOn(); } else ap.turnOff();
    apSeenOn = !!ap.on; forget();
  }
  const forget = () => Object.keys(seen).forEach(k => delete seen[k]);   // values GeoFS changes itself on engage are not pilot edits
  let lockedObj = null;
  function lockThrottle() {        // while the A/T commands thrust, nothing else can move it
    if (!window.controls || lockedObj === controls) return;
    const d = Object.getOwnPropertyDescriptor(controls, 'throttle');
    let raw = controls.throttle;
    const get = d && d.get ? () => d.get.call(controls) : () => raw;
    const set = d && d.set ? v => d.set.call(controls, v) : v => { raw = v; };
    Object.defineProperty(controls, 'throttle', {
      configurable: true, enumerable: true,
      get: () => { if (thrCmd === null) return get(); set(thrCmd); return thrCmd; },
      set: v => { if (thrCmd === null) set(v); }
    });
    lockedObj = controls;
  }
  function hookUpdate(ap) {        // GeoFS A/P never touches the throttle
    lockThrottle();
    if (!ap) return;
    const pid = ap.PIDs && ap.PIDs.throttle;
    if (pid && !pid.__g787) {
      pid.__g787 = true;
      const compute = pid.compute;
      pid.compute = function () { return is787() ? controls.throttle : compute.apply(this, arguments); };
    }
    if (ap.__g787 || typeof ap.update !== 'function') return;
    ap.__g787 = true;
    const orig = ap.update;
    ap.update = function () { const t = controls.throttle, r = orig.apply(this, arguments); if (is787()) controls.throttle = t; return r; };
  }
  function syncFromGeofs() {       // edits made on the GeoFS A/P panel come back to the MCP
    const ap = AP(); if (!ap) return;
    const on = !!ap.on;
    if (on !== apSeenOn) {
      apSeenOn = on;
      if (on && !engaged()) { s.apL = true; s.holdAlt = Math.round(altNow() / 100) * 100; hookUpdate(ap); forget(); toast('A/P ENGAGED'); }
      if (!on && engaged()) { s.apL = s.apR = false; raise('warn', 'A/P DISCONNECT'); }
    }
    Object.keys(FIELD).forEach(k => {
      const v = apRead(ap, k);
      if (!isFinite(v)) return;
      if (seen[k] !== undefined && v !== seen[k]) {
        if (k === 'hdg') { s.hdg = norm(Math.round(v)); if (s.lat === 'HOLD') s.lat = 'SEL'; }
        if (k === 'alt') s.alt = v;
        if (k === 'spd') { s.ias = Math.round(v); s.useMach = false; }
        if (k === 'vs' && s.vert === 'VS') s.vs = v;
      }
      seen[k] = v;
    });
  }

  /* ---- autothrottle mod (geofs.autothrottle): the MCP engages it and tells it what to do ---- */
  const atm = () => { const m = window.geofs && geofs.autothrottle; return m && typeof m.drive === 'function' ? m : null; };
  function driveAtm() {
    const m = atm(); if (!m) return;
    if (!s.at) { if (m.external) m.drive(null); return; }
    m.drive({ knots: speedTarget(), thrust: s.thr === 'THR' && !s.flare ? 0.92 : undefined, retard: s.flare });
  }

  function setAT(on) {
    s.armL = s.armR = on; updateAT();
  }
  function updateAT() {
    const was = s.at; s.at = s.armL || s.armR;
    if (was !== s.at) { thrCmd = null; driveAtm(); if (s.at) { alerts.caution = ''; toast('A/T ENGAGED'); } else raise('caution', 'A/T DISCONNECT'); }
  }
  function setAP(side, on) {
    const before = engaged();
    if (on && (onGround() || radio() < 100)) return toast('A/P NOT AVAILABLE ON GROUND');
    if (on && !AP()) return toast('GEOFS AUTOPILOT UNAVAILABLE');
    s[side] = on;
    if (!before && on) {
      if (s.vert === 'ALT') s.holdAlt = Math.round(altNow() / 100) * 100;
      if (s.lat === 'HOLD') s.holdHdg = hdgNow();
      alerts.warn = ''; apPower(true); toast('A/P ENGAGED');
    }
    if (before && !engaged()) { apPower(false); raise('warn', 'A/P DISCONNECT'); }
  }
  function disconnect() { if (!engaged()) { alerts.warn = ''; return; } s.apL = s.apR = false; apPower(false); raise('warn', 'A/P DISCONNECT'); }

  /* ---- navigation ---- */
  function toPoint(lat, lon) {
    const p = inst().llaLocation, dn = (lat - p[0]) * 60, de = (lon - p[1]) * 60 * Math.cos(p[0] * D2R);
    return { nm: Math.hypot(dn, de), brg: norm(Math.atan2(de, dn) / D2R) };
  }
  const route = () => { const f = window.geofs && geofs.flightPlan; return ((f && (f.waypointArray || f.waypoints)) || []).filter(w => isFinite(+w.lat) && isFinite(+w.lon)); };
  function findRunway(crs, tol) {
    let best = null, score = 1e9;
    Object.values((window.geofs && geofs.runways && geofs.runways.nearRunways) || {}).forEach(r => {
      if (!r || !r.location || !isFinite(r.heading)) return;
      const lat = r.location[0], lon = r.location[1], c = Math.cos(lat * D2R);
      let end;
      if (r.lengthInLla && isFinite(r.lengthInLla[0])) end = [lat + r.lengthInLla[0], lon + r.lengthInLla[1]];
      else { const len = (r.lengthFeet || 8000) / 6076 / 60; end = [lat + len * Math.cos(r.heading * D2R), lon + len * Math.sin(r.heading * D2R) / c]; }
      [[[lat, lon], r.heading], [end, r.heading + 180]].forEach(([th, h]) => {
        const t = toPoint(th[0], th[1]), ahead = Math.abs(wrap(t.brg - h));
        if (Math.abs(wrap(h - crs)) > tol || t.nm > 35 || (t.nm > 0.6 && ahead > 60)) return;
        const sc = t.nm * Math.sin(Math.min(90, ahead) * D2R) * 10 + t.nm;
        if (sc < score) { score = sc; best = { th, crs: norm(h) }; }
      });
    });
    return best;
  }
  function navaid() {
    const N = window.geofs && geofs.nav, U = N && (N.units || N.radios), u = U && (U.NAV1 || U[0] || U[1]);
    return (u && (u.navaid || u.station || u.selectedNavaid || u.currentNavaid || u.target)) || null;
  }
  function tunedILS() {            // only what is tuned on the GeoFS radio panel (NAV1)
    const v = V(), raw = navaid();
    if (!v.NAV1Direction && !(raw && (+v.NAV1Distance > 0 || isFinite(parseFloat(v.NAV1CourseDeviation))))) return null;
    const na = raw || {}, pos = na.lla || na.location || [na.lat, na.lon];
    if (/ndb/i.test(na.type || '') || /^vor/i.test(na.type || '')) return null;
    const crs = [na.heading, na.course, v.NAV1Course, v.NAV1OBS].map(parseFloat).find(isFinite), want = crs === undefined ? hdgNow() : crs;
    const rw = findRunway(want, 8) || findRunway(want, 25) || (isFinite(+pos[0]) && crs !== undefined ? { th: [+pos[0], +pos[1]], crs } : null);
    return rw && { th: rw.th, crs: rw.crs, slope: +na.slope || 3, dist: +v.NAV1Distance, to: v.NAV1Direction !== 'from', elev: parseFloat(na.elevation) };
  }
  const gsDist = () => {           // metres to the glide path aim point
    const geo = toPoint(ils.th[0], ils.th[1]).nm * 1852 + 300, d = ils.to ? ils.dist + 600 : Math.abs(ils.dist - 600);
    return ils.dist > 0 && d < geo * 2 + 1500 && d > geo / 2 - 1500 ? d : geo;   // ignore a NAV distance in unexpected units
  };
  const gsAlt = () => (+V().groundElevationFeet || 0) + Math.tan(ils.slope * D2R) * gsDist() * 3.28084;
  const cduLimits = () => { const c = window.g787cdu; return (c && (c.vnav || c.restrictions)) || (window.GFSBus && GFSBus.cduVnav) || null; };
  function speedTarget() {
    let v = s.useMach && +V().mach > 0.2 ? kias() * s.mach / +V().mach : s.ias;
    const l = s.vert === 'VNAV' && cduLimits();
    if (l && +l.spd > 0 && altNow() < (+l.spdAlt || 10000)) v = Math.min(v, +l.spd);
    return v;
  }
  function vnavAlt() {             // flight plan altitude constraints, bounded by the MCP window
    const r = route(), alt = altNow(), w = r.slice(wp).find(x => +x.alt > 0), a = w ? +w.alt : s.alt;
    return a >= alt ? Math.max(alt, Math.min(a, s.alt)) : Math.min(alt, Math.max(a, s.alt));
  }
  function health() {              // reads the 787 overhead when it is installed
    const o = window.g787ovhd && g787ovhd.state && g787ovhd.state(), h = { fault: '', severe: false };
    if (V().enginesOn === false) h.severe = true;
    if (!o) return h;
    if (['genL1', 'genL2', 'genR1', 'genR2'].some(k => !o[k]) || ['drvL1', 'drvL2', 'drvR1', 'drvR2'].some(k => o[k])) h.fault = 'ELEC';
    if (!o.hydL || !o.hydR || ['c1', 'c2', 'demL', 'demR'].some(k => o[k] === 'OFF')) h.fault = 'HYD';
    if (['pLf', 'pLa', 'pRf', 'pRa'].some(k => !o[k])) h.fault = 'FUEL';
    if (!o.hydL && !o.hydR) h.severe = true;
    return h;
  }

  function fly(dt) {
    const ap = AP(), alt = altNow(), ra = radio(), p = inst().llaLocation, ground = onGround();
    if (lastPos) { const dn = p[0] - lastPos[0], de = (p[1] - lastPos[1]) * Math.cos(p[0] * D2R); if (Math.hypot(dn, de) > 1e-6) track = norm(Math.atan2(de, dn) / D2R); }
    lastPos = [p[0], p[1]];
    const r = route();
    if (r.length && (s.lat === 'LNAV' || s.vert === 'VNAV')) {
      wp = clamp(wp, 0, r.length - 1);
      const t = toPoint(+r[wp].lat, +r[wp].lon);
      if (wp < r.length - 1 && (t.nm < 2 || (t.nm < 6 && Math.abs(wrap(t.brg - hdgNow())) > 90))) wp++;
    }
    /* ILS capture */
    if (s.locArm || s.gsArm || s.lat === 'LOC') ils = tunedILS() || ils;
    if (s.locArm && ils) {
      const t = toPoint(ils.th[0], ils.th[1]), off = wrap(t.brg - ils.crs);
      if (Math.abs(wrap(hdgNow() - ils.crs)) < 90 && t.nm < 30 && Math.abs(off) < 90 && (Math.abs(off) < 5 || Math.abs(t.nm * Math.sin(off * D2R)) < 0.2)) { s.lat = 'LOC'; s.locArm = false; toast('LOC CAPTURE'); }
    }
    if (s.gsArm && s.lat === 'LOC' && ils) {
      const err = alt - gsAlt(), band = Math.max(150, gsDist() * 3.28084 * Math.tan(0.35 * D2R));
      if (Math.abs(err) < (ra < 1500 ? band * 2 : band) || (lastGsErr !== null && err * lastGsErr < 0)) { s.vert = 'GS'; s.gsArm = false; toast('G/S CAPTURE'); }
      lastGsErr = err;
    } else lastGsErr = null;
    /* autoland status */
    const h = health(), was = s.land;
    s.land = '';
    if (s.vert === 'GS' && s.lat === 'LOC' && ra < 1500) s.land = !s.at || !(s.fdL || s.fdR) || h.severe ? 'NO AUTOLAND' : h.fault ? 'LAND 2' : 'LAND 3';
    if (s.land !== was && /^(LAND 2|NO)/.test(s.land)) raise('caution', s.land + (h.fault ? ' ' + h.fault : ''));
    /* flare: thrust retard from 40 ft on the glide slope, with or without A/P */
    if (s.at && !ground && !s.flare && s.vert === 'GS' && ra <= 40 && (+V().climbrate || 0) < 0) { s.flare = true; thrCmd = controls.throttle; }
    if (s.flare && ra > 100 && !ground) s.flare = false;       // go-around
    if (ground && s.flare) {
      tdAt = tdAt || Date.now();
      if (engaged()) disconnect();
      if (Date.now() - tdAt > 2000) { s.flare = false; tdAt = 0; s.vert = 'ALT'; s.lat = 'SEL'; setAT(false); alerts.caution = ''; controls.throttle = thrCmd = 0; }
    }
    /* A/T */
    const k = kias(); accel += (((lastKias === null ? 0 : k - lastKias) / Math.max(dt, 0.05)) - accel) * 0.3; lastKias = k;
    if (s.flare && !atm()) thrCmd = Math.max(0, (thrCmd || 0) - 0.45 * dt);
    else if (s.at && !atm()) {
      if (thrCmd === null) thrCmd = clamp(controls.throttle, 0, 1);
      thrCmd = s.thr === 'THR' ? 0.92 : clamp(thrCmd + clamp((speedTarget() - k) * 0.008 - accel * 0.05, -0.2, 0.2) * dt, 0, 1);
    } else thrCmd = null;
    s.fdHdg = s.lat === 'LOC' && ils ? norm(ils.crs + clamp(wrap(toPoint(ils.th[0], ils.th[1]).brg - ils.crs) * 7, -30, 30)) : null;
    s.fdVs = s.vert === 'GS' && ils ? (ra < 50 ? -150 : -gsKt() * 101.27 * Math.tan(ils.slope * D2R) + clamp((gsAlt() - alt) * 4, -500, 600)) : null;
    if (!engaged() || !ap) return;
    /* A/P guidance */
    let hdg = s.lat === 'HOLD' ? s.holdHdg : s.hdg;
    if (s.lat === 'LNAV') { if (r.length) hdg = toPoint(+r[wp].lat, +r[wp].lon).brg; else { s.lat = 'HOLD'; s.holdHdg = hdgNow(); toast('NO ROUTE FOR LNAV'); } }
    if (s.fdHdg !== null) hdg = s.fdHdg;
    if (s.trk && track !== null && s.lat !== 'LOC' && s.lat !== 'LNAV') hdg = norm(hdg + wrap(hdgNow() - track));
    if (s.useFpa) s.vs = Math.round(Math.tan(s.fpa * D2R) * gsKt() * 101.27 / 50) * 50;
    let tAlt = s.holdAlt, rate = 1200;
    if (s.vert === 'VS') { tAlt = s.vs > 0 ? (s.alt > alt ? s.alt : 45000) : s.vs < 0 ? (s.alt < alt ? s.alt : 0) : alt; rate = Math.abs(s.vs); }
    if (s.vert === 'FLCH') { tAlt = s.alt; rate = s.alt > alt ? 2200 : 1800; }
    if (s.vert === 'VNAV') { tAlt = vnavAlt(); rate = tAlt > alt ? 2000 : 1600; }
    /* capture only while closing on the selected altitude, so V/S can be engaged at that altitude */
    if ((s.vert === 'VS' || s.vert === 'FLCH') && (s.alt - alt) * (s.vert === 'VS' ? s.vs : s.alt - alt) > 0 && Math.abs(s.alt - alt) < Math.max(80, rate * 0.12)) { s.vert = 'ALT'; s.holdAlt = tAlt = s.alt; toast('ALT CAPTURE'); }
    if (s.fdVs !== null) { tAlt = s.fdVs < 0 ? 0 : alt + 1000; rate = Math.abs(s.fdVs); }
    const want = Math.sign(tAlt - alt), got = +V().climbrate || 0;   // some builds read climb rate with the opposite sign
    wrongFor = Math.abs(tAlt - alt) > 300 && got * want < -300 ? wrongFor + dt : 0;
    if (wrongFor > 6) { vsSign *= -1; wrongFor = 0; }
    if (ap.definition) ap.definition.maxBankAngle = s.bank === 'AUTO' ? 25 : +s.bank;
    apWrite(ap, 'hdg', Math.round(hdg)); apWrite(ap, 'alt', Math.round(tAlt)); apWrite(ap, 'vs', Math.round(rate * (want < 0 ? -1 : 1) * vsSign)); apWrite(ap, 'spd', Math.round(speedTarget()));
  }
  function mirrorSelections() {    // with A/P off the GeoFS panel still shows the MCP selections
    const ap = AP(); if (!ap || engaged()) return;
    [['hdg', Math.round(s.hdg)], ['alt', s.alt], ['spd', Math.round(speedTarget())], ['vs', s.vs]].forEach(([k, v]) => { if (apRead(ap, k) !== v) apWrite(ap, k, v); });
  }

  function depower() {             // dead buses: A/P, A/T and autobrake let go, warnings clear
    const ap = AP();
    if (engaged() || (ap && ap.on)) { s.apL = s.apR = false; apPower(false); }
    Object.assign(s, { armL: false, armR: false, at: false, locArm: false, gsArm: false, flare: false, land: '', fdHdg: null, fdVs: null });
    thrCmd = lastKias = lastPos = lastMins = lastGsErr = null; tdAt = 0; accel = 0; alerts.warn = alerts.caution = '';
    if (braking && window.controls) controls.brakes = 0;
    braking = 0; fast = false; airborne = false; flash = {};
    driveAtm();
  }

  /* ---- mode selection ---- */
  const holdAlt = () => { s.vert = 'ALT'; s.holdAlt = Math.round(altNow() / 100) * 100; };
  function setVert(m) { s.gsArm = false; if (s.vert === m) return holdAlt(); s.vert = m; if (m === 'VS') { s.vs = Math.round((+V().climbrate || 0) / 100) * 100; s.fpa = s.useFpa ? +(Math.atan(s.vs / Math.max(1, gsKt() * 101.27)) / D2R).toFixed(1) : 0; } }
  const holdHdg = () => { s.lat = 'HOLD'; s.holdHdg = hdgNow(); s.locArm = false; };
  function lnav() {
    if (s.lat === 'LNAV') return holdHdg();
    const r = route(); if (!r.length) return toast('NO ROUTE FOR LNAV');
    s.lat = 'LNAV'; wp = r.reduce((b, w, i) => (toPoint(+w.lat, +w.lon).nm < toPoint(+r[b].lat, +r[b].lon).nm ? i : b), 0);
  }
  function approach(app) {
    if (app ? s.gsArm || s.vert === 'GS' : s.locArm || (s.lat === 'LOC' && s.vert !== 'GS')) {
      if (app) { if (s.vert === 'GS') holdAlt(); s.gsArm = false; }
      s.locArm = false; if (s.lat === 'LOC') holdHdg(); return;
    }
    ils = tunedILS();
    if (s.lat !== 'LOC') s.locArm = true;
    if (app) s.gsArm = true;
    toast((app ? 'APP' : 'LOC') + (ils ? ' ARMED' : ' ARMED: TUNE NAV1 TO AN ILS'));
  }
  const turn = {
    ias: n => { if (s.useMach) s.mach = clamp(+(s.mach + n * 0.01).toFixed(2), 0.4, 0.9); else s.ias = clamp(s.ias + n, 100, 399); },
    hdg: n => { s.hdg = norm(Math.round(s.hdg) + n); if (s.lat === 'HOLD') s.lat = 'SEL'; },
    bank: n => { s.bank = BANKS[clamp(BANKS.indexOf(s.bank) + Math.sign(n), 0, 5)]; },
    alt: n => { s.alt = clamp(Math.round(s.alt / 100) * 100 + n * s.altStep, 0, 45000); },
    vs: n => { if (s.vert !== 'VS') setVert('VS'); if (s.useFpa) s.fpa = clamp(+(s.fpa + n * 0.1).toFixed(1), -9.9, 9.9); else s.vs = clamp(s.vs + n * 100, -8000, 6000); }
  };
  const fmt = {
    ias: () => (s.useMach ? '.' + Math.round(s.mach * 100) : String(s.ias)),
    hdg: () => String(Math.round(s.hdg) % 360).padStart(3, '0'),
    vs: () => (s.vert !== 'VS' ? '-----' : s.useFpa ? (s.fpa < 0 ? '-' : '+') + Math.abs(s.fpa).toFixed(1) : (s.vs < 0 ? '-' : '+') + String(Math.abs(s.vs)).padStart(4, '0')),
    alt: () => String(s.alt)
  };
  const autoland = () => /^LAND/.test(s.land);
  const rollout = () => autoland() && s.flare && onGround();
  const fma = () => ({
    at: !s.at ? '' : s.flare ? 'IDLE' : s.thr === 'THR' ? 'THR REF' : 'SPD',
    lat: rollout() ? 'ROLLOUT' : s.lat === 'LNAV' ? 'LNAV' : s.lat === 'LOC' ? 'LOC' : s.lat === 'HOLD' ? (s.trk ? 'TRK HOLD' : 'HDG HOLD') : s.trk ? 'TRK SEL' : 'HDG SEL',
    vert: s.flare ? 'FLARE' : { ALT: 'ALT', VS: s.useFpa ? 'FPA' : 'V/S', FLCH: 'FLCH SPD', VNAV: 'VNAV PTH', GS: 'G/S' }[s.vert],
    armLat: s.locArm ? 'LOC' : autoland() && !rollout() ? 'ROLLOUT' : '', armVert: s.gsArm ? 'G/S' : autoland() && !s.flare ? 'FLARE' : '', ap: s.land || (engaged() ? 'A/P' : s.fdL || s.fdR ? 'FLT DIR' : ''),
    hdg: s.fdHdg, vs: s.fdVs
  });

  /* ================= panels and controls (panel units) ================= */
  const PANELS = {               // w, h, default [left, top, width] as screen fractions
    mcp: [1400, 312, [0.295, 0.02, 0.41]], sideL: [790, 312, [0.064, 0.02, 0.228]], sideR: [790, 312, [0.708, 0.02, 0.228]],
    warnL: [210, 190, [0.002, 0.03, 0.06]], warnR: [210, 190, [0.938, 0.03, 0.06]], gear: [330, 646, [0.74, 0.3, 0.11]], isfd: [370, 378, [0.13, 0.4, 0.13]]
  };
  const CT = [];
  const add = (p, id, type, x, y, o) => { const c = Object.assign({ p, id: p + '.' + id, type, x, y }, o); CT.push(c); return c; };
  const isFl = id => flash[id] > Date.now();
  const rot = {};
  const knob = (p, id, x, y, r, fn, o) => add(p, id, 'knob', x, y, Object.assign({ r, h: 24, turn: n => { rot[p + '.' + id] = (rot[p + '.' + id] || 0) + clamp(n, -3, 3) * 14; fn(n); }, angle: () => rot[p + '.' + id] || 0 }, o));
  const btn = (p, id, x, y, w, h, act, lit, o) => add(p, id, 'btn', x, y, Object.assign({ w, h, act, lit: lit || (() => isFl(p + '.' + id)) }, o));
  const rbtn = (p, id, x, y, r, act, lit) => add(p, id, 'rbtn', x, y, { r, act, lit: lit || (() => isFl(p + '.' + id)) });

  /* MCP */
  btn('mcp', 'apL', 55, 90, 48, 36, () => setAP('apL', !s.apL), () => s.apL);
  btn('mcp', 'apR', 1345, 88, 48, 36, () => setAP('apR', !s.apR), () => s.apR);
  btn('mcp', 'clbcon', 160, 196, 50, 32, () => { s.thr = s.thr === 'THR' ? 'SPD' : 'THR'; }, () => s.thr === 'THR');
  btn('mcp', 'at', 166, 266, 50, 32, () => { if (s.at && s.thr === 'SPD') setAT(false); else { s.thr = 'SPD'; setAT(true); } }, () => s.at);
  [['armL', 127], ['armR', 175]].forEach(([k, x]) => add('mcp', k, 'at', x, 82, { w: 40, h: 60, on: () => s[k], act: () => { s[k] = !s[k]; updateAT(); } }));
  [['fdL', 59], ['fdR', 1340]].forEach(([k, x]) => add('mcp', k, 'lever', x, 250, { w: 40, h: 52, on: () => s[k], act: () => { s[k] = !s[k]; } }));
  btn('mcp', 'lnav', 432, 134, 62, 40, lnav, () => s.lat === 'LNAV');
  btn('mcp', 'vnav', 432, 200, 62, 40, () => setVert('VNAV'), () => s.vert === 'VNAV');
  btn('mcp', 'flch', 430, 266, 62, 40, () => setVert('FLCH'), () => s.vert === 'FLCH');
  btn('mcp', 'hdgHold', 676, 265, 54, 32, holdHdg, () => s.lat === 'HOLD');
  btn('mcp', 'vsfpa', 1010, 265, 54, 32, () => setVert('VS'), () => s.vert === 'VS');
  btn('mcp', 'altHold', 1144, 265, 54, 32, holdAlt, () => s.vert === 'ALT');
  btn('mcp', 'loc', 1256, 200, 54, 32, () => approach(false), () => s.locArm || (s.lat === 'LOC' && s.vert !== 'GS'));
  btn('mcp', 'app', 1256, 264, 54, 32, () => approach(true), () => s.gsArm || s.vert === 'GS');
  add('mcp', 'disengage', 'bar', 553, 276, { w: 84, h: 38, act: disconnect });
  rbtn('mcp', 'iasMach', 309, 28, 13, () => { s.useMach = !s.useMach; if (s.useMach && +V().mach > 0.2) s.mach = +(+V().mach).toFixed(2); }, () => s.useMach);
  rbtn('mcp', 'hdgTrk', 678, 28, 13, () => { s.trk = !s.trk; }, () => s.trk);
  rbtn('mcp', 'vsFpa', 930, 28, 13, () => { s.useFpa = !s.useFpa; s.fpa = 0; s.vs = 0; }, () => s.useFpa);
  rbtn('mcp', 'xfr1', 421, 59, 13, () => { s.ias = Math.round(kias()) || s.ias; });
  rbtn('mcp', 'xfr2', 790, 60, 13, () => { s.hdg = Math.round(hdgNow()); });
  rbtn('mcp', 'xfr3', 1256, 60, 13, () => { s.alt = Math.round(altNow() / 100) * 100; });
  knob('mcp', 'iasKnob', 290, 219, 33, turn.ias, { push: () => { s.ias = Math.round(kias()) || s.ias; } });
  add('mcp', 'bank', 'ring', 657, 192, { r: 49, h: 9, turn: turn.bank, angle: () => ({ AUTO: -66, 5: -44, 10: -22, 15: 0, 20: 22, 25: 44 }[s.bank]) });
  knob('mcp', 'hdgKnob', 657, 192, 30, turn.hdg, { push: () => { s.lat = 'SEL'; s.locArm = false; } });
  add('mcp', 'altStep', 'ring', 1144, 182, { r: 45, h: 9, turn: n => { s.altStep = n > 0 ? 1000 : 100; }, angle: () => (s.altStep === 1000 ? 45 : -45) });
  knob('mcp', 'altKnob', 1144, 182, 28, turn.alt, { push: () => { if (s.vert === 'VNAV') { const r = route(); const w = r.slice(wp).find(x => +x.alt > 0); if (w) wp = r.indexOf(w) + 1; toast('ALT INTV'); } } });
  add('mcp', 'vsWheel', 'wheel', 935, 207, { w: 34, h: 134, hz: 20, turn: n => { rot.vs = (rot.vs || 0) + clamp(n, -3, 3) * 0.07; turn.vs(n); }, angle: () => rot.vs || 0 });

  /* EFIS + MFD control: two identical units */
  const G = () => window.g787 || null;
  const nd = () => G() || (toast('ND ADDON NOT LOADED'), null);
  [['sideL', 'L'], ['sideR', 'R']].forEach(([p, side]) => {
    const e = cfg.efis[side], o = side.toLowerCase(), key = n => n + o;
    const mark = n => () => { cfg.loc[key(n)] = !cfg.loc[key(n)]; }, is = n => () => !!cfg.loc[key(n)];
    knob(p, 'mins', 66, 82, 27, n => { e.mins = clamp(e.mins + n * 10, 0, e.minsBaro ? 20000 : 2000); toast((e.minsBaro ? 'BARO ' : 'RADIO ') + 'MINS ' + e.mins); },
      { push: () => { e.minsBaro = !e.minsBaro; e.mins = e.minsBaro ? Math.max(0, Math.round(((+V().groundElevationFeet || 0) + 200 - (e.qfe ? e.qfeRef : 0)) / 10) * 10) : 200; toast((e.minsBaro ? 'BARO ' : 'RADIO ') + 'MINS ' + e.mins); } });
    rbtn(p, 'rst', 66, 138, 11, () => { e.mins = 200; e.minsBaro = false; });
    btn(p, 'fpv', 168, 66, 48, 32, mark('fpv'), is('fpv'));
    btn(p, 'mtrs', 234, 66, 48, 32, () => { mark('mtrs')(); toast('ALT ' + Math.round(altNow() * 0.3048) + ' M'); }, is('mtrs'));
    knob(p, 'baro', 360, 82, 27, n => { e.baro = clamp(e.baro + n, 900, 1100); e.std = false; toast('BARO ' + e.baro + ' HPA'); },
      { push: () => { e.qfe = !e.qfe; e.std = false; e.qfeRef = Math.round(+V().groundElevationFeet || 0); toast(e.qfe ? 'QFE, FIELD ' + e.qfeRef + ' FT' : 'QNH'); } });
    rbtn(p, 'std', 360, 133, 11, () => { e.std = !e.std; toast(e.std ? 'BARO STD' : 'BARO ' + e.baro); }, () => e.std);
    knob(p, 'ndMode', 96, 208, 27, n => { const g = nd(); if (g && g._t) g._t.S.ndPage = n < 0 ? 'plan' : 'map'; }, { angle: () => (G() && G()._t && G()._t.S.ndPage === 'plan' ? -42 : 42) });
    btn(p, 'menu', 205, 210, 48, 32, () => { e.menu = ((e.menu || 0) + 1) % 5; const m = [[1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]][e.menu], g = nd(); if (g) g.set({ arpt: !!m[0], wpt: !!m[1], sta: !!m[2] }); });
    knob(p, 'range', 302, 208, 28, n => { const g = nd(); if (g) g.stepRange(Math.sign(n)); }, { push: () => { const g = nd(); if (g && g._t) g._t.S.ndPage = g._t.S.ndPage === 'plan' ? 'map' : 'plan'; } });
    ['terr', 'tfc', 'wxr'].forEach((n, i) => btn(p, n, 66 + i * 74, 278, 54, 32, () => { mark(n)(); toast(n.toUpperCase() + (cfg.loc[key(n)] ? ' ON' : ' OFF')); }, is(n)));
    btn(p, 'poi', 362, 278, 54, 32, mark('poi'), is('poi'));
  });

  /* warning panels (transparent background) */
  const clearMsgs = () => { if (window.GFSBus && GFSBus.msgs) GFSBus.msgs.length = 0; };
  const MASTER = { warnL: 140, warnR: 70 };          // left: over CANC/RJCT, right: over ACPT/CANC
  Object.keys(MASTER).forEach(p => {
    add(p, 'master', 'cap', MASTER[p], 56, { w: 100, h: 92, lit: () => !!(alerts.warn || alerts.caution), act: () => { alerts.warn = alerts.caution = ''; } });
    add(p, 'acpt', 'cap', 36, 146, { w: 66, h: 66, act: () => toast('DATALINK: NO MESSAGE TO ACCEPT') });
    add(p, 'canc', 'cap', 105, 146, { w: 66, h: 66, act: () => { clearMsgs(); toast('MESSAGES CANCELLED'); } });
    add(p, 'rjct', 'cap', 174, 146, { w: 66, h: 66, act: () => toast('DATALINK: NO MESSAGE TO REJECT') });
  });

  /* MFD display control, right half of each unit */
  const PAGES = [['sys', 'SYS', 80, 128], ['cdu', 'CDU', 215, 128], ['info', 'INFO', 350, 128], ['chkl', 'CHKL', 80, 212], ['comm', 'COMM', 215, 212], ['nd', 'ND', 350, 212]];
  const DX = 390, sel = { L: 'L', R: 'R' };          // which MFD each unit is driving
  const slotOf = x => (x === 'L' ? 'eicas' : 'systems');
  function mfdPage(side, p) {          // pages come from the shared database; SYS again = next synoptic
    const x = sel[side], g = nd();
    if (!g) return;
    if (!g.select) return toast('UPDATE THE GLASS COCKPIT ADDON');
    g.select(slotOf(x), p); cfg.pages[x] = p; save();
  }
  const pageOn = (side, p) => { const g = G(), x = sel[side]; return (g && g.page ? g.page(slotOf(x)) : cfg.pages[x]) === p; };
  ['L', 'R'].forEach(side => {
    const u = 'side' + side, page = p => () => pageOn(side, p);
    [['L', 170], ['R', 260]].forEach(([k, x]) => btn(u, 'sel' + k, x + DX, 60, 52, 32, () => { sel[side] = k; }, () => sel[side] === k));
    PAGES.forEach(([p, , x, y]) => btn(u, p, x + DX, y, 80, 36, () => mfdPage(side, p), page(p)));
    rbtn(u, 'eng', 100 + DX, 282, 17, () => mfdPage(side, 'eng'), page('eng'));
    rbtn(u, 'rcl', 330 + DX, 282, 17, clearMsgs);
  });

  /* gear lever (right side) and autobrake */
  const gearPos = () => { const p = window.controls && controls.gear && controls.gear.position; return clamp(typeof p === 'number' ? p : +V().gearPosition || 0, 0, 1); };
  function toggleGear() {
    try {
      if (controls.setters && controls.setters.setGear && controls.setters.setGear.set) return controls.setters.setGear.set();
      if (controls.gear && controls.gear.toggle) return controls.gear.toggle();
    } catch (e) {}
    ['keydown', 'keyup'].forEach(t => document.dispatchEvent(new KeyboardEvent(t, { key: 'g', code: 'KeyG', keyCode: 71, which: 71, bubbles: true })));
  }
  let ovrdUntil = 0;
  const ABRK = [['RTO', -128], ['OFF', -98], ['DISARM', -66], ['1', -34], ['2', 0], ['3', 34], ['4', 66], ['MAX AUTO', 100]];
  add('gear', 'handle', 'handle', 239, 232, { w: 84, h: 240, dy: () => 318 - 168 * gearPos() - 232, act: () => { if (gearPos() < 0.5 && onGround() && Date.now() > ovrdUntil) return toast('GEAR LEVER LOCKED'); toggleGear(); } });
  rbtn('gear', 'ovrd', 139, 142, 18, () => { ovrdUntil = Date.now() + 5000; toast('LEVER LOCK OVERRIDE'); }, () => Date.now() < ovrdUntil);
  add('gear', 'altn', 'guard', 80, 300, { w: 58, h: 150, open: () => cfg.altn, act: () => { cfg.altn = !cfg.altn; if (cfg.altn && gearPos() > 0.5) { toggleGear(); toast('ALTN GEAR EXTENSION'); } } });
  knob('gear', 'abrk', 163, 539, 38, n => { cfg.abrk = clamp(cfg.abrk + Math.sign(n), 0, ABRK.length - 1); toast('AUTOBRAKE ' + ABRK[cfg.abrk][0]); }, { angle: () => ABRK[cfg.abrk][1] });

  /* standby instrument */
  btn('isfd', 'app', 114, 19, 84, 28, () => { cfg.sapp = !cfg.sapp; if (cfg.sapp && !tunedILS()) toast('ISFD APP: NO ILS TUNED'); });
  btn('isfd', 'hpin', 232, 19, 84, 28, () => { cfg.sin = !cfg.sin; });
  btn('isfd', 'plus', 21, 134, 28, 66, () => { cfg.sbaro = clamp(cfg.sbaro + 1, 900, 1100); });
  btn('isfd', 'minus', 21, 251, 28, 66, () => { cfg.sbaro = clamp(cfg.sbaro - 1, 900, 1100); });
  btn('isfd', 'rst', 117, 353, 70, 30, () => toast('ISFD ATT RESET'));
  knob('isfd', 'baro', 320, 332, 30, n => { cfg.sbaro = clamp(cfg.sbaro + n, 900, 1100); });

  /* ---- autobrake and minimums ---- */
  let airborne = false, braking = 0, fast = false, lastMins = null;
  function autobrake() {
    const gs = gsKt(), idle = controls.throttle < 0.1, sel = cfg.abrk, ra = radio();
    if (!onGround()) { if (ra > 20) airborne = true; fast = false; }
    else {
      if (gs > 85) fast = true;
      if (airborne && gs > 30 && idle && sel >= 3) { braking = [0.2, 0.4, 0.6, 0.8, 1][sel - 3]; toast('AUTOBRAKE ' + ABRK[sel][0]); }
      if (sel === 0 && fast && !airborne && idle) { braking = 1; toast('AUTOBRAKE RTO'); }
      airborne = false;
    }
    if (braking && (gs < 3 || controls.throttle > 0.3 || (sel < 3 && sel !== 0))) { braking = 0; fast = false; controls.brakes = 0; cfg.abrk = 2; }
    const now = { ra, baro: altNow() };
    if (lastMins && (+V().climbrate || 0) < 0 && ['L', 'R'].some(k => { const e = cfg.efis[k], n = e.minsBaro ? 'baro' : 'ra'; return lastMins[n] > e.mins + (e.minsBaro && e.qfe ? e.qfeRef : 0) && now[n] <= e.mins + (e.minsBaro && e.qfe ? e.qfeRef : 0); })) toast('MINIMUMS');
    lastMins = now;
  }

  /* ================= artwork: legends, lamps, screens (drawn unlit on legends, so they glow) ================= */
  let day = 1, sunAt = 0, night = false;
  function sunlight() {
    if (Date.now() - sunAt < 1000) return day;
    sunAt = Date.now();
    try {
      const v = geofs.api.viewer, T = Cesium.Transforms, C3 = Cesium.Cartesian3, jd = v.clock.currentTime;
      const m = T.computeIcrfToFixedMatrix(jd) || T.computeTemeToPseudoFixedMatrix(jd);
      const sun = Cesium.Matrix3.multiplyByVector(m, Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd), new C3());
      const t = clamp((C3.dot(C3.normalize(sun, sun), C3.normalize(v.camera.positionWC, new C3())) + 0.1) / 0.35, 0, 1);
      day = t * t * (3 - 2 * t);
    } catch (e) {}
    return day;
  }
  let g = null;                  // 2D context being painted
  const ink = () => (night ? '#ffe3b0' : '#ece8ce');
  function txt(t, x, y, size, col, weight) {
    const c = col || ink();
    g.font = (weight || 'bold') + ' ' + Math.round(size * 1.12) + 'px "Futura Condensed","Roboto Condensed","Arial Narrow",Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = c; g.shadowColor = night ? '#ffb45a' : c; g.shadowBlur = night ? 9 : 2; g.fillText(t, x, y); if (night) g.fillText(t, x, y); g.shadowBlur = 0;
  }
  const labels = list => list.forEach(a => txt(a[0], a[1], a[2], a[3]));
  function stroke(w, fn, col) { g.strokeStyle = col || ink(); g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.shadowColor = '#ffb45a'; g.shadowBlur = night ? 7 : 0; g.beginPath(); fn(); g.stroke(); g.shadowBlur = 0; }
  const line = (a, b, c, d) => stroke(3.5, () => { g.moveTo(a, b); g.lineTo(c, d); });
  /* thin, rounded, separate segments on a 10 x 18 grid */
  const SEGS = { a: [1.5, 0, 8.5, 0], b: [10, 1.5, 10, 7.6], c: [10, 10.4, 10, 16.5], d: [1.5, 18, 8.5, 18], e: [0, 10.4, 0, 16.5], f: [0, 1.5, 0, 7.6], g: [1.5, 9, 8.5, 9], h: [5, 4.6, 5, 13.4], p: [5, 17.9, 5, 18] };
  const GL = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', '+': 'gh', '.': 'p' };
  function digits(str, x, y, w, h) {
    if (!powered()) { g.fillStyle = '#010103'; g.fillRect(x, y, w, h); return; }
    const bg = g.createLinearGradient(0, y, 0, y + h); bg.addColorStop(0, '#010209'); bg.addColorStop(1, '#06102e');
    g.fillStyle = bg; g.fillRect(x, y, w, h); g.strokeStyle = '#1a2444'; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, w - 2, h - 2);
    const chars = String(str).split(''), dh = h * 0.6, sc = dh / 18, step = Math.min(15.2 * sc, (w - 12) / chars.length), sx = Math.min(sc, step / 15);
    let cx = x + (w - step * chars.length) / 2 + (step - 10 * sx) / 2;
    g.save(); g.strokeStyle = '#eef4ff'; g.lineWidth = 3; g.lineCap = g.lineJoin = 'round'; g.shadowColor = '#5d86ff'; g.shadowBlur = night ? 10 : 5;
    chars.forEach(ch => {
      for (const k of GL[ch] || '') {
        const q = SEGS[k], px = i => cx + q[i] * sx + (18 - q[i + 1]) * sc * 0.07, py = i => y + (h - dh) / 2 + q[i] * sc;
        g.beginPath(); g.moveTo(px(0), py(1)); g.lineTo(px(2), py(3)); g.stroke();
      }
      cx += step;
    });
    g.restore();
  }
  const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };

  const DRAW = {};
  DRAW.mcp = () => {
    [['ias', 240, 135], ['hdg', 610, 135], ['vs', 858, 140], ['alt', 1066, 150]].forEach(([k, x, w]) => digits(fmt[k](), x, 54, w, 68));
    labels([['A/P', 55, 58, 18], ['A/P', 1345, 56, 18], ['A/T ARM', 151, 18, 17], ['L', 127, 39, 14], ['R', 175, 39, 14], ['OFF', 151, 134, 14],
      ['F/D', 64, 196, 16], ['ON', 64, 215, 13], ['OFF', 63, 291, 13], ['F/D', 1340, 196, 16], ['ON', 1340, 215, 13], ['OFF', 1340, 291, 13],
      ['CLB/CON', 165, 167, 14], ['A/T', 166, 238, 15], ['IAS', 264, 30, 15], ['MACH', 358, 30, 15], ['XFR', 421, 30, 14],
      ['LNAV', 432, 103, 14], ['VNAV', 432, 169, 14], ['FLCH', 430, 235, 14], ['HDG', 636, 30, 15], ['TRK', 720, 30, 15], ['XFR', 790, 30, 14],
      ['10', 612, 140, 14], ['AUTO', 582, 178, 14], ['30', 732, 140, 14], ['BANK', 752, 186, 13], ['LIMIT', 752, 203, 13], ['HOLD', 676, 237, 14],
      ['V/S', 884, 30, 15], ['FPA', 976, 30, 15], ['DOWN', 866, 162, 13], ['UP', 870, 272, 13], ['VS/FPA', 1010, 237, 13],
      ['ALTITUDE', 1140, 30, 15], ['XFR', 1256, 30, 14], ['AUTO', 1078, 134, 13], ['1000', 1214, 134, 13], ['HOLD', 1144, 237, 14],
      ['LOC/FAC', 1256, 171, 13], ['APP', 1256, 235, 14], ['A/P DISENGAGE', 553, 236, 14]]);
    [[309, 28], [678, 28], [930, 28]].forEach(([x, y]) => stroke(3, () => { rr(x - 21, y - 18, 42, 36, 9); }));
    line(871, 182, 871, 248);
    [[182, -1], [248, 1]].forEach(([y, d]) => { g.fillStyle = ink(); g.beginPath(); g.moveTo(871, y + d * 6); g.lineTo(864, y - d * 8); g.lineTo(878, y - d * 8); g.fill(); });
    [[290, 180, 290, 134], [290, 134, 396, 134], [326, 212, 396, 200], [318, 248, 395, 266], [260, 240, 194, 264]].forEach(a => line(...a));
    for (let a = -66; a <= 66; a += 22) { const r = a * D2R; line(657 + 54 * Math.sin(r), 192 - 54 * Math.cos(r), 657 + 62 * Math.sin(r), 192 - 62 * Math.cos(r)); }
    g.save(); g.beginPath(); g.rect(516, 261, 74, 30); g.clip();
    for (let i = 0, y = 255; i < 7; i++) { g.fillStyle = i % 2 ? '#d8d8d0' : '#0a0a0a'; g.beginPath(); g.moveTo(511 + i * 14, y + 42); g.lineTo(525 + i * 14, y + 42); g.lineTo(539 + i * 14, y); g.lineTo(525 + i * 14, y); g.fill(); }
    g.restore();
  };
  DRAW.sideL = DRAW.sideR = () => {
    labels([['MFD', 215, 17, 16], ['L', 170, 31, 14], ['R', 260, 31, 14], ['ENG', 100, 252, 14], ['CANC/RCL', 330, 252, 14]].concat(PAGES.map(([, t, x, y]) => [t, x, y - 32, 15])).map(([t, x, y, n]) => [t, x + DX, y, n]));
    line(421, 22, 421, 290);
    labels([['MINS', 66, 18, 15], ['RADIO', 25, 44, 12], ['BARO', 109, 44, 12], ['RST', 66, 162, 12], ['FPV', 168, 34, 14], ['MTRS', 234, 34, 14],
      ['BARO SET', 360, 18, 15], ['IN', 320, 44, 12], ['HPA', 402, 44, 12], ['STD', 360, 157, 12],
      ['ND', 96, 150, 15], ['PLAN', 42, 184, 12], ['MAP', 152, 184, 12], ['MENU', 205, 180, 13], ['RANGE', 302, 150, 15], ['CTR', 354, 210, 12],
      ['TERR', 66, 248, 13], ['TFC', 140, 248, 13], ['WXR', 214, 248, 13], ['POI', 362, 248, 13]]);
    line(130, 20, 130, 112); line(292, 20, 292, 112); line(20, 176 - 3, 130, 173); line(236, 173, 410, 173);
  };
  const cap = (t, x, y, size, col) => String(t).split('|').forEach((l, i, a) => txt(l, x, y + (i - (a.length - 1) / 2) * size * 1.5, size, col));
  DRAW.warnL = DRAW.warnR = name => {
    const x = MASTER[name];
    cap('WARNING', x, 36, 18, alerts.warn ? '#ff4438' : undefined); cap('CAUTION', x, 78, 18, alerts.caution ? '#ffb21e' : undefined);
    stroke(3, () => g.arc(36, 146, 25, 0, 6.29));
    cap('ACPT', 36, 147, 14); cap('CANC', 105, 147, 14); cap('RJCT', 174, 147, 14);
  };
  DRAW.gear = () => {
    labels([['UP', 262, 54, 16], ['RETRACT', 164, 45, 15], ['270K-.82M', 164, 66, 15], ['LOCK', 139, 177, 14], ['OVRD', 139, 198, 14], ['ALTN', 81, 160, 14], ['GEAR', 81, 180, 14],
      ['NORM', 80, 213, 13], ['DOWN', 78, 404, 14], ['DN', 262, 406, 16], ['EXTEND', 168, 396, 15], ['270K-.82M', 168, 416, 15], ['AUTOBRAKE', 163, 448, 16],
      ['DISARM', 76, 516, 14], ['OFF', 88, 547, 14], ['RTO', 96, 582, 14], ['1', 124, 484, 15], ['2', 163, 473, 15], ['3', 202, 484, 15], ['4', 226, 508, 15], ['MAX', 252, 534, 14], ['AUTO', 252, 555, 14]]);
    g.fillStyle = '#020304'; rr(200, 112, 78, 234, 30); g.fill();
  };
  /* ILS deviation for the ISFD APP display, in dots (positive: fly right / fly up) */
  function isfdDev() {
    const r = tunedILS(); if (!r || !inst()) return null;
    const t = toPoint(r.th[0], r.th[1]), m = t.nm * 1852 + 300;
    const loc = wrap(t.brg - r.crs), gs = r.slope - Math.atan2((altNow() - (+V().groundElevationFeet || 0)) * 0.3048, m) / D2R;
    return { loc: clamp(loc, -2.4, 2.4), gs: clamp(gs / 0.35, -2.4, 2.4) };
  }
  const poly = (pts, fill, edge, w = 2) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); if (fill) { g.fillStyle = fill; g.fill(); } if (edge) { g.strokeStyle = edge; g.lineWidth = w; g.stroke(); } };
  const rect = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  const flat = (t, x, y, size, col = '#fff') => { g.font = 'bold ' + size + 'px "Roboto Condensed","Arial Narrow",Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = col; g.fillText(t, x, y); };
  DRAW.isfd = () => {
    labels([['APP', 114, 19, 17], ['HP/IN', 232, 19, 17], ['+', 21, 134, 28], ['−', 21, 251, 28], ['RST', 117, 354, 17], ['ATT', 58, 354, 15], ['BARO', 250, 354, 15]]);
    rect(43, 46, 280, 282, '#000');
    if (!powered()) return;
    const v = V(), k = kias(), alt = altNow(), pitch = +v.atilt || 0, roll = +v.aroll || 0, hdg = hdgNow();
    const cx = 175.5, cy = 187, PX = 4.4;
    g.save(); g.beginPath(); g.rect(43, 76, 280, 222); g.clip();
    /* horizon and pitch ladder */
    g.save(); g.translate(cx, cy); g.rotate(-roll * D2R); g.translate(0, pitch * PX);
    rect(-600, -900, 1200, 900, '#1b78d8'); rect(-600, 0, 1200, 900, '#70461c'); rect(-600, -1, 1200, 2, '#fff');
    for (let i = -36; i <= 36; i++) {
      const q = i * 2.5, y = -q * PX; if (!i || Math.abs(y + pitch * PX) > 68) continue;
      const w = i % 4 === 0 ? 30 : i % 2 === 0 ? 15 : 7;
      rect(-w, y - 1, 2 * w, 2, '#fff');
      if (i % 4 === 0) [-42, 42].forEach(x => flat(String(Math.abs(q)), x, y, 13));
    }
    g.restore();
    /* bank scale, sky pointer and slip marker */
    const R = 88, at = (a, r) => [cx + r * Math.sin(a * D2R), cy - r * Math.cos(a * D2R)];
    g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, R, -150 * D2R, -30 * D2R); g.stroke();
    [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60].forEach(a => { g.beginPath(); g.moveTo(...at(a, R)); g.lineTo(...at(a, R + (Math.abs(a) === 30 || Math.abs(a) === 60 ? 11 : 6))); g.stroke(); });
    poly([at(0, R), at(-4.5, R + 11), at(4.5, R + 11)], '#fff');
    g.save(); g.translate(cx, cy); g.rotate(-roll * D2R);
    poly([[0, 1 - R], [-7, 13 - R], [7, 13 - R]], '#fff'); poly([[-8, 15 - R], [8, 15 - R], [10, 19 - R], [-10, 19 - R]], '#fff');
    g.restore();
    /* fixed aircraft symbol */
    [-1, 1].forEach(n => poly([[62, -3], [22, -3], [22, 11], [28, 11], [28, 3], [62, 3]].map(([x, y]) => [cx + n * x, cy + y]), '#000', '#fff', 1.6));
    rect(cx - 4, cy - 4, 8, 8, '#fff'); rect(cx - 2.5, cy - 2.5, 5, 5, '#000');
    /* speed and altitude tapes */
    rect(43, 76, 47, 222, '#6d737d'); rect(261, 76, 62, 222, '#6d737d');
    for (let sp = Math.floor(k / 10) * 10 - 60; sp <= k + 60; sp += 10) {
      if (sp < 30) continue;
      const y = cy - (sp - k) * 2.4; rect(sp % 20 ? 84 : 80, y - 1, sp % 20 ? 6 : 10, 2, '#fff');
      if (!(sp % 20)) flat(String(sp), 62, y, 16);
    }
    for (let a = Math.floor(alt / 100) * 100 - 300; a <= alt + 300; a += 100) {
      const y = cy - (a - alt) * 0.55; rect(261, y - 1, 8, 2, '#fff');
      if (!(a % 200)) flat(String(a), 296, y, 15);
    }
    /* APP: localizer and glide slope scales */
    if (cfg.sapp) {
      const d = isfdDev(), dia = (x, y) => poly([[x, y - 7], [x + 6, y], [x, y + 7], [x - 6, y]], '#ff3df2', '#000', 1);
      rect(cx - 62, 275, 124, 18, 'rgba(0,0,0,.55)'); rect(241, cy - 62, 18, 124, 'rgba(0,0,0,.55)');
      [-2, -1, 1, 2].forEach(n => { g.strokeStyle = '#fff'; g.lineWidth = 1.5; [[cx + n * 24, 284], [250, cy + n * 24]].forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 3, 0, 6.29); g.stroke(); }); });
      rect(cx - 1, 276, 2, 16, '#fff'); rect(242, cy - 1, 16, 2, '#fff');
      if (d) { dia(cx + d.loc * 24, 284); dia(250, cy - d.gs * 24); }
    }
    g.restore();
    /* readout windows with rolling digits */
    const drum = (x, y, top, h, val, step, fmt, size) => {
      g.save(); g.beginPath(); g.rect(x - 16, top, 32, h); g.clip();
      const base = Math.floor(val / step) * step, f = (val - base) / step;
      for (let i = -2; i <= 2; i++) if (base + i * step >= 0) flat(fmt(base + i * step), x, y - (i - f) * size * 0.95, size);
      g.restore();
    };
    poly([[45, 171], [86, 171], [86, 180], [94, 187], [86, 194], [86, 203], [45, 203]], '#000', '#fff');
    const spd = Math.max(30, k);
    flat(String(Math.floor(spd / 10)), 61, 188, 25); drum(76, 188, 173, 28, spd, 1, n => String(n % 10), 23);
    poly([[253, 187], [261, 180], [261, 171], [321, 171], [321, 203], [261, 203], [261, 194]], '#000', '#fff');
    const abs = Math.abs(alt), lead = Math.floor(abs / 100);
    flat((alt < -10 ? '-' : '') + Math.floor(lead / 10), 276, 188, 24); flat(String(lead % 10), 292, 189, 19);
    drum(308, 188, 173, 28, abs, 20, n => String(n % 100).padStart(2, '0'), 17);
    /* baro setting, mode and heading strip */
    flat(cfg.sin ? (cfg.sbaro * 0.02953).toFixed(2) + ' IN' : cfg.sbaro + ' HPA', 268, 61, 17, '#35ff6a');
    if (cfg.sapp) flat('APP', 70, 61, 18, '#35ff6a');
    g.save(); g.beginPath(); g.rect(94, 298, 163, 30); g.clip();
    for (let d = Math.floor(hdg / 5) * 5 - 30; d <= hdg + 30; d += 5) {
      const x = cx + (d - hdg) * 4.6; rect(x - 0.75, 299, 1.5, d % 10 ? 4 : 7, '#fff');
      if (!(norm(d) % 10)) flat(String(norm(d)).padStart(3, '0'), x, 317, 15);
    }
    g.restore();
    poly([[cx, 308], [cx - 6, 297], [cx + 6, 297]], '#ffe23a', '#000', 1);
  };
  /* what makes each panel's artwork change */
  const SIG = {
    mcp: () => [fmt.ias(), fmt.hdg(), fmt.vs(), fmt.alt()], warnL: () => alerts, warnR: () => alerts,
    isfd: () => [Math.round(kias() * 5), Math.round(altNow() / 2), Math.round((+V().atilt || 0) * 4), Math.round((+V().aroll || 0) * 2), Math.round(hdgNow() * 2), cfg.sbaro, cfg.sin, cfg.sapp, cfg.sapp && isfdDev()]
  };

  /* ================= 3D renderer (same technique as the 787 overhead) ================= */
  const ov = document.createElement('canvas');
  ov.style.cssText = 'position:fixed;pointer-events:none;z-index:999971;display:none';
  document.body.appendChild(ov);
  const gl = ov.getContext('webgl2', { premultipliedAlpha: false, antialias: true });
  if (!gl) { toast('MCP NEEDS WEBGL2'); return; }
  const shader = (t, src) => { const h = gl.createShader(t); gl.shaderSource(h, src); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(h)); return h; };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, `attribute vec3 p,n,c; attribute float t; uniform mat4 V,M; uniform mediump vec2 dim; varying vec3 N,col; varying vec2 uv; varying float tx;
    void main(){ vec4 q=M*vec4(p,1.); gl_Position=V*q; uv=q.xy/dim; N=mat3(M)*n; col=c; tx=t; }`));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, `precision mediump float; varying vec3 N,col; varying vec2 uv; varying float tx; uniform sampler2D s; uniform vec3 base; uniform float amb, pw; uniform mediump vec2 dim;
    void main(){ float l=max(dot(normalize(N),normalize(vec3(-.35,-.6,.72))),0.);
      float grain=fract(sin(dot(floor(uv*dim/1.6),vec2(12.9898,78.233)))*43758.5453)-.5;
      vec3 o = col.r<0. ? base*(-col.r)*(.8+.28*l)*(1.+grain*.02) : col*(.45+.75*l)*amb;
      if(tx>1.5) o=col; else if(tx>.5){ vec4 d=texture2D(s,uv); o=mix(o,d.rgb*mix(max(amb*.6,.12),1.,pw),d.a); }
      gl_FragColor=vec4(o,1.); }`));
  gl.linkProgram(prog); gl.useProgram(prog);
  const loc = n => gl.getUniformLocation(prog, n), U = { V: loc('V'), M: loc('M'), base: loc('base'), amb: loc('amb'), pw: loc('pw'), dim: loc('dim') };
  const AT = ['p', 'n', 'c', 't'].map(n => gl.getAttribLocation(prog, n));

  const circle = (r, n = 28, cx = 0, cy = 0, knurl = 0) => Array.from({ length: n }, (_, i) => { const q = i % 2 ? r * (1 - knurl) : r; return [cx + q * Math.cos(i / n * 6.2832), cy + q * Math.sin(i / n * 6.2832)]; });
  const box = (w, h, cx = 0, cy = 0, k = 0) => {
    const a = w / 2, b = h / 2;
    return (k ? [[-a + k, -b], [a - k, -b], [a, -b + k], [a, b - k], [a - k, b], [-a + k, b], [-a, b - k], [-a, -b + k]] : [[-a, -b], [a, -b], [a, b], [-a, b]]).map(([x, y]) => [x + cx, y + cy]);
  };
  function prism(m, pts, z0, z1, col, scale = 1, textured = 0) {
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const top = pts.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
    const v = (p, z, n, t) => m.push(p[0], p[1], z, ...n, ...col, t);
    pts.forEach((a, i) => {
      const j = (i + 1) % pts.length, b = pts[j], nx = b[1] - a[1], ny = a[0] - b[0], L = Math.hypot(nx, ny) || 1, n = [nx / L, ny / L, 0.25], side = textured > 1.5 ? textured : 0;
      v(a, z0, n, side); v(b, z0, n, side); v(top[j], z1, n, side); v(a, z0, n, side); v(top[j], z1, n, side); v(top[i], z1, n, side);
      v([cx, cy], z1, [0, 0, 1], textured); v(top[i], z1, [0, 0, 1], textured); v(top[j], z1, [0, 0, 1], textured);
    });
    return m;
  }
  function prismX(m, ptsYZ, x0, x1, col) {      // extruded along the x axis, both end caps
    const t = prism([], ptsYZ, x0, x1, col);
    const put = (flip) => { for (let i = 0; i < t.length; i += 10) { const [px, py, pz, nx, ny, nz] = t.slice(i, i + 6), cap = nz === 1 && flip; if (flip && nz !== 1) continue; m.push(cap ? x0 : pz, px, py, cap ? -1 : nz, nx, ny, ...t.slice(i + 6, i + 10)); } };
    put(false); put(true);
    return m;
  }
  function mesh(data) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return { b, n: data.length / 10 }; }
  const dark = [0.055, 0.058, 0.066], body = [0.13, 0.135, 0.148], grey = [0.62, 0.63, 0.6], metal = [0.56, 0.58, 0.62], white = [0.93, 0.93, 0.89], black = [0.022, 0.022, 0.026];

  const cache = {};
  const part = (key, build) => cache[key] || (cache[key] = mesh(build([])));
  const lamp = (w, on) => part('lamp' + w + on, m => prism(m, box(w, 4.5), 11, 12.4, on ? [1, 0.93, 0.68] : [0.13, 0.11, 0.06], 0.9, 2));
  const capMesh = (w, h) => part('cap' + w + 'x' + h, m => { prism(m, box(w, h, 0, 0, 6), 0, 7, dark); prism(m, box(w - 1, h - 1, 0, 0, 6), 7, 11, black, 0.92, 1); return m; });
  const knobMesh = r => part('knob' + r, m => {
    prism(m, circle(r, 48, 0, 0, 0.09), 4, 17, grey, 0.96); prism(m, circle(r * 0.93), 17, 21, grey, 0.86); prism(m, circle(r * 0.66), 21, 22.5, grey.map(v => v * 1.14), 0.94);
    prism(m, box(Math.max(4, r * 0.15), r * 0.62, 0, -r * 0.5), 21, 23.6, black); prism(m, box(Math.max(1.8, r * 0.065), r * 0.52, 0, -r * 0.52), 23.6, 24.2, white);
    return prism(m, circle(r * 0.12, 12), 22.5, 23.2, black);
  });
  const abrkMesh = () => part('abrk', m => {    // 787 autobrake selector: round skirt, long grip, striped pointer end
    const ivory = [0.82, 0.83, 0.82], grip = [[-9, -40], [9, -40], [19, -20], [20, 45], [15, 51], [-15, 51], [-20, 45], [-19, -20]];
    prism(m, circle(37, 48), 3, 13, ivory.map(v => v * 0.86), 0.93);
    prism(m, grip, 13, 28, ivory, 0.95); prism(m, grip.map(([x, y]) => [x * 0.86, y * 0.93]), 28, 33, ivory.map(v => v * 1.07), 0.9);
    prism(m, box(13, 34, 0, -18), 33, 33.6, black); return prism(m, box(5, 34, 0, -18), 33.6, 34.2, white);
  });
  const baroMesh = r => part('baro' + r, m => {   // knurled standby baro knob with concentric face
    const tone = v => [v, v * 1.02, v * 1.07];
    prism(m, circle(r * 1.06, 40), 2, 7, tone(0.2), 0.95); prism(m, circle(r * 0.9, 56, 0, 0, 0.12), 7, 30, tone(0.5), 0.97);
    prism(m, circle(r * 0.76, 40), 30, 32, tone(0.66), 0.95); prism(m, circle(r * 0.54, 32), 32, 33, tone(0.45), 0.97);
    return prism(m, circle(r * 0.34, 28), 33, 34.5, tone(0.62), 0.9);
  });
  const ringMesh = r => part('ring' + r, m => { prism(m, circle(r, 60, 0, 0, 0.05), 0, 6, grey.map(v => v * 0.55), 0.96); prism(m, circle(r * 0.9, 40), 6, 8, dark, 0.93); return prism(m, box(5, r * 0.24, 0, -r * 0.8), 8, 9.4, white); });
  const atMesh = () => part('at', m => {        // thick paddle with the white ridged cover
    prism(m, box(34, 14), 0, 6, black);
    prismX(m, [[-23, 5], [23, 5], [23, 14], [-23, 14]], -18, 18, black);
    prismX(m, [[-23, 14], [23, 14], [22, 19], [11, 22], [5, 31], [0, 34], [-5, 31], [-11, 22], [-22, 19]], -18, 18, white);
    return prismX(m, [[-22, 19], [-14, 21], [-14, 23], [-22, 21]], -18.3, 18.3, metal);
  });
  const leverMesh = () => part('lever', m => { prism(m, circle(7, 16), 0, 22, metal, 0.72); prism(m, box(20, 26, 0, 0, 7), 20, 30, grey, 0.92); return prism(m, box(16, 20, 0, 0, 6), 30, 34, white, 0.6); });
  const wheelMesh = () => part('wheel', m => {
    const R = 112, ring = (r, a0 = 0, n = 48) => Array.from({ length: n }, (_, i) => [r * Math.cos(a0 + i / n * 6.2832), r * Math.sin(a0 + i / n * 6.2832)]);
    prismX(m, ring(R), -15, 15, grey.map(v => v * 0.85));
    for (let i = 0; i < 72; i++) { const a = i / 72 * 6.2832, c = Math.cos(a), q = Math.sin(a), at = (r, t) => [r * c - t * q, r * q + t * c]; prismX(m, [at(R - 1, -2), at(R + 4, -1.3), at(R + 4, 1.3), at(R - 1, 2)], -15.5, 15.5, i % 6 ? white : metal); }
    prismX(m, ring(R + 5), -17, -15.5, metal); return prismX(m, ring(R + 5), 15.5, 17, metal);
  });
  const roundMesh = r => part('round' + r, m => { prism(m, circle(r), 0, 5, body, 0.95); return prism(m, circle(r - 2.5), 5, 11, black, 0.8); });
  const barMesh = () => part('bar', m => { prism(m, box(84, 38, 0, 0, 5), 0, 8, dark); return prism(m, box(78, 32, 0, 0, 4), 8, 13, body, 0.95, 1); });
  const handleMesh = () => part('handle', m => {
    prism(m, box(18, 22, 0, 0, 5), 0, 28, metal, 0.85);
    const disc = r => circle(r, 36).map(([y, z]) => [y, z + 36]);
    prismX(m, disc(24), -30, -18, white); prismX(m, disc(29), -18, 18, white); prismX(m, disc(24), 18, 30, white);
    prismX(m, disc(10), -33, -30, metal); return prismX(m, disc(10), 30, 33, metal);
  });
  const guardMesh = () => part('guard', m => { prism(m, box(52, 66, 0, 34, 8), 0, 9, black, 0.95); prism(m, box(40, 56, 0, 34, 6), 9, 14, body, 0.82); return prism(m, box(56, 7, 0, 2, 2), 0, 16, metal, 0.8); });
  const altnMesh = () => part('altn', m => { prism(m, box(40, 54, 0, 34), 0, 3, black); return prism(m, box(26, 36, 0, 34, 6), 3, 8, [0.45, 0.07, 0.05], 0.85); });
  const WELL = { knob: c => prism([], circle(c.r * 1.2, 40), 0, 3.5, dark, 0.92), rbtn: c => prism([], circle(c.r + 5), 0, 3, metal, 0.88),
    btn: c => { const m = []; [[0, -c.h / 2 - 2, c.w + 8, 4], [0, c.h / 2 + 2, c.w + 8, 4], [-c.w / 2 - 2, 0, 4, c.h], [c.w / 2 + 2, 0, 4, c.h]].forEach(([x, y, w, h]) => prism(m, box(w, h, x, y), 0, 8, c.p === 'isfd' ? [0.17, 0.18, 0.21] : [-1.7, 0, 0], 0.93)); return m; },
    lever: () => prism([], circle(13, 20), 0, 4, dark, 0.85), at: () => prism([], box(46, 66, 0, 0, 6), 0, 3, dark, 0.92),
    wheel: c => { const m = []; [[-23, 0, 6, c.h + 10], [23, 0, 6, c.h + 10], [0, -c.h / 2 - 4, 40, 6], [0, c.h / 2 + 4, 40, 6]].forEach(([x, y, w, h]) => prism(m, box(w, h, x, y), 0, 9, [-1.5, 0, 0], 0.92)); return m; } };

  function staticMesh(name) {
    const [W, H] = PANELS[name], m = [], clear = name.startsWith('warn');
    const screw = (x, y) => { prism(m, circle(7, 14, x, y), 1, 4, metal, 0.8); prism(m, box(9, 1.8, x, y), 4, 4.5, black); };
    const screen = (x, y, w, h) => { prism(m, box(w + 10, h + 10, x, y, 4), 0, 5, black, 0.95); prism(m, box(w, h, x, y), 5, 5.6, black, 1, 1); };
    if (name === 'isfd') {          // its own slate bezel with cut corners and a light sensor
      prism(m, box(W + 4, H + 4, W / 2, H / 2, 34), -14, 0, [0.29, 0.31, 0.35], 0.975, 1);
      prism(m, box(296, 298, 183, 187, 6), 0, 2.5, [0.17, 0.18, 0.21], 0.985);
      prism(m, box(17, 19, 347, 72, 2), 0, 3, black); prism(m, box(11, 13, 347, 72), 3, 3.6, [0.82, 0.8, 0.62], 0.9);
      [[13, 192], [W - 13, 192]].forEach(p => screw(...p));
    } else if (!clear) {
      prism(m, box(W + 4, H + 4, W / 2, H / 2, 10), -14, 0, [-1, 0, 0], 0.995, 1);
      [[14, 14], [W - 14, 14], [14, H - 14], [W - 14, H - 14]].forEach(p => screw(...p));
    }
    if (name === 'mcp') { [[240, 135], [610, 135], [858, 140], [1066, 150]].forEach(([x, w]) => screen(x + w / 2, 88, w, 68)); [[469, 46], [802, 142], [545, 179], [1084, 263]].forEach(p => screw(...p)); [218, 514, 815, 1052, 1302].forEach(x => prism(m, box(3, H - 16, x, H / 2), 0, 1.6, [-0.45, 0, 0])); }
    if (name === 'isfd') screen(183, 187, 280, 282);
    CT.filter(c => c.p === name && WELL[c.type]).forEach(c => { const w = WELL[c.type](c); for (let i = 0; i < w.length; i += 10) m.push(w[i] + c.x, w[i + 1] + c.y, ...w.slice(i + 2, i + 10)); });
    return mesh(m);
  }

  const P = {};
  Object.entries(PANELS).forEach(([name, [W, H, d]]) => {
    const cv = document.createElement('canvas'); cv.width = W * 2; cv.height = H * 2;
    const saved = cfg.p[name] || {}, dx = d[0], dy = d[1];
    const def = () => { const w = innerWidth * d[2], h = w * H / W, x = innerWidth * dx, y = innerHeight * dy; return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(p => [p[0] / innerWidth, p[1] / innerHeight]); };
    P[name] = { name, W, H, def, cv, g: cv.getContext('2d'), tex: gl.createTexture(), sig: null, st: staticMesh(name), cur: saved.c || def(), anchor: saved.a || null, base: null, sun: undefined, V: null };
  });

  const model = (x, y, z, rz = 0, rx = 0) => { const a = Math.cos(rz), b = Math.sin(rz), c = Math.cos(rx), d = Math.sin(rx); return new Float32Array([a, b, 0, 0, -b * c, a * c, d, 0, b * d, -a * d, c, 0, x, y, z, 1]); };
  function drawMesh(m, mat) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
    [[3, 0], [3, 12], [3, 24], [1, 36]].forEach(([n, o], i) => { gl.enableVertexAttribArray(AT[i]); gl.vertexAttribPointer(AT[i], n, gl.FLOAT, false, 40, o); });
    gl.uniformMatrix4fv(U.M, false, mat); gl.drawArrays(gl.TRIANGLES, 0, m.n);
  }
  const pose = {};                                 // animated values
  const ease = (k, t) => (pose[k] = pose[k] === undefined ? t : pose[k] + (t - pose[k]) * 0.3);
  function drawControl(c) {
    const { x, y } = c, down = isFl(c.id);
    switch (c.type) {
      case 'btn': drawMesh(capMesh(c.w, c.h), model(x, y, down ? -3 : 0)); if (c.p !== 'isfd') drawMesh(lamp(Math.round(c.w * 0.62), powered() && !!c.lit()), model(x, y + c.h * 0.24, down ? -3 : 0)); break;
      case 'cap': drawMesh(capMesh(c.w, c.h), model(x, y, down ? -3 : 0)); break;
      case 'rbtn': drawMesh(roundMesh(c.r), model(x, y, down ? -3 : 0)); if (c.lit && c.p !== 'gear') drawMesh(part('dot' + (powered() && !!c.lit()), m => prism(m, circle(3.4, 14), 11, 12, powered() && c.lit() ? [1, 0.8, 0.25] : [0.1, 0.08, 0.04], 0.8, 2)), model(x, y, down ? -3 : 0)); break;
      case 'knob': drawMesh(c.id === 'gear.abrk' ? abrkMesh() : c.id === 'isfd.baro' ? baroMesh(c.r) : knobMesh(c.r), model(x, y, 0, ease(c.id, c.angle() * D2R))); break;
      case 'ring': drawMesh(ringMesh(c.r), model(x, y, 0, ease(c.id, c.angle() * D2R))); break;
      case 'at': drawMesh(atMesh(), model(x, y, 0, 0, ease(c.id, c.on() ? 0.34 : -0.34))); break;          // armed = up
      case 'lever': drawMesh(leverMesh(), model(x, y, 0, 0, ease(c.id, c.on() ? 0.55 : -0.55))); break;
      case 'wheel': drawMesh(wheelMesh(), model(x, y, -94, 0, ease(c.id, c.angle()))); break;
      case 'bar': drawMesh(barMesh(), model(x, y, down ? -3 : 0)); break;
      case 'handle': drawMesh(handleMesh(), model(x, y + ease(c.id, c.dy()), 0)); break;
      case 'guard': drawMesh(altnMesh(), model(x, y - 75, 0)); drawMesh(guardMesh(), model(x, y - 75, 8, 0, ease(c.id, c.open() ? 1.5 : 0))); break;
    }
  }

  /* ---------------- cockpit lock (from the 787 overhead) ---------------- */
  const partMM = name => { const m = name === 'root' ? inst().object3d.model : ((inst().parts || {})[name] || {})['3dmodel']; return m && ((m._model && m._model.modelMatrix) || m.modelMatrix); };
  function cockpitRef() {       // a cockpit interior part: the exterior (root) matrix goes stale in cockpit view
    const parts = inst().parts || {}, names = Object.keys(parts).filter(n => n.indexOf('g787') !== 0);
    const pfd = names.find(n => parts[n].renderer && /pfd|primary/i.test(n + ' ' + parts[n].renderer.name));
    return [pfd && parts[pfd].parent, pfd, names.find(n => /cockpit|interior|overhead|ovhd/i.test(n)), 'root'].find(n => n && partMM(n)) || 'root';
  }
  const rectPx = () => { const sc = scene(); return sc && sc.canvas ? sc.canvas.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight }; };
  function lock(pn) {
    try {
      const sc = scene(), C3 = Cesium.Cartesian3, ref = cockpitRef(), off = rectPx(), inv = Cesium.Matrix4.inverse(partMM(ref), new Cesium.Matrix4());
      const local = w => { const l = Cesium.Matrix4.multiplyByPoint(inv, w, new C3()); return [l.x, l.y, l.z]; };
      const sub = (a, b) => a.map((v, i) => v - b[i]), O = local(sc.camera.positionWC), depth = [];
      const d = pn.cur.map(p => {
        const q = new Cesium.Cartesian2(p[0] * innerWidth - off.left, p[1] * innerHeight - off.top), r = sc.camera.getPickRay(q);
        try { const w = sc.pickPosition(q), dist = w && C3.distance(w, sc.camera.positionWC); if (dist < 4) depth.push(dist); } catch (e) {}
        return sub(local(C3.add(r.origin, r.direction, new C3())), O);
      });
      const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
      const m = [d[1].map(v => -v), d[2], d[3].map(v => -v)], rhs = d[0].map(v => -v), D = det(...m);
      const t = [1, ...[0, 1, 2].map(i => det(...m.map((col, j) => (i === j ? rhs : col))) / D)];
      if (!t.every(v => v > 0)) return null;
      depth.sort((a, b) => a - b);
      const k = (depth.length ? depth[depth.length >> 1] : 0.8) * 4 / t.reduce((a, b) => a + b);
      const Q = d.map((v, i) => v.map((x, j) => O[j] + x * t[i] * k));
      const X = sub(Q[1], Q[0]).map((v, i) => (v + Q[2][i] - Q[3][i]) / 2), Y = sub(Q[3], Q[0]).map((v, i) => (v + Q[2][i] - Q[1][i]) / 2);
      let N = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
      const len = Math.hypot(...X) / pn.W / Math.hypot(...N) * (sub(O, Q[0]).reduce((a, v, i) => a + v * N[i], 0) < 0 ? -1 : 1);
      N = N.map(v => v * len);
      return { ref, A: [...X.map(v => v / pn.W), 0, ...Y.map(v => v / pn.H), 0, ...N, 0, ...Q[0], 1] };
    } catch (e) { console.error('[787 MCP]', e); return null; }
  }
  /* one colour for every panel: your pick, else the 787 cockpit grey-blue */
  const COCKPIT = { c: [24 / 255, 38 / 255, 50 / 255], sun: 1 };
  let picking = false, pickAt = null;
  const panelColour = pn => cfg.panel || (pn.base ? { c: pn.base, sun: pn.sun === undefined ? 1 : pn.sun } : COCKPIT);
  function readPick() {           // must run straight after GeoFS renders
    const at = pickAt; pickAt = null;
    try {
      const sc = scene(), off = rectPx(), k = sc.canvas.width / off.width, c = document.createElement('canvas'); c.width = c.height = 5;
      const x2 = c.getContext('2d', { willReadFrequently: true });
      x2.drawImage(sc.canvas, (at[0] - off.left) * k - 2, (at[1] - off.top) * k - 2, 5, 5, 0, 0, 5, 5);
      const d = x2.getImageData(0, 0, 5, 5).data, got = [];
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) got.push([d[i], d[i + 1], d[i + 2]]);
      got.sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
      const med = got[got.length >> 1];
      if (!med) return toast('COULD NOT READ THAT SPOT');
      cfg.panel = { c: med.map(v => v / 255), sun: sunlight() }; save();
      toast('PANEL COLOUR RGB ' + med.join(', '));
    } catch (e) { console.warn('[787 MCP] colour pick', e); toast('COULD NOT READ THAT SPOT'); }
  }
  addEventListener('pointerdown', e => {
    if (!picking || (e.target && e.target.closest && e.target.closest('button'))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    picking = false; pickAt = [e.clientX, e.clientY];
  }, true);

  function homography(src, dst) {
    const A = [];
    src.forEach(([x, y], i) => { const [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]); });
    for (let i = 0; i < 8; i++) {
      let p = i;
      for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-9) return null;
      [A[i], A[p]] = [A[p], A[i]];
      for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let k = i; k < 9; k++) A[r][k] -= f * A[i][k]; }
    }
    return A.map((r, i) => r[8] / r[i]);
  }
  let aligning = false, drag = null, selected = 'mcp';
  function viewMatrix(pn, off) {
    if (pn.anchor && !aligning) {
      const cam = scene().camera, mm = partMM(pn.anchor.ref), M4 = Cesium.Matrix4;
      if (!mm) return null;
      const proj = M4.computePerspectiveFieldOfView(cam.frustum.fovy, off.width / off.height, 0.01, 100, new M4());
      const mv = M4.multiply(cam.viewMatrix, mm, new M4());
      return new Float32Array(M4.toArray(M4.multiply(proj, M4.multiply(mv, M4.fromArray(pn.anchor.A), new M4()), new M4())));
    }
    const h = homography([[0, 0], [pn.W, 0], [pn.W, pn.H], [0, pn.H]], pn.cur.map(p => [p[0] * innerWidth - off.left, p[1] * innerHeight - off.top]));
    if (!h) return null;
    const a = 2 / off.width, b = 2 / off.height;
    return new Float32Array([h[0] * a - h[6], h[6] - h[3] * b, 0, h[6], h[1] * a - h[7], h[7] - h[4] * b, 0, h[7], 0, -0.0004, -0.001, 0, h[2] * a - 1, 1 - h[5] * b, 0, 1]);
  }
  const project = (m, off, x, y, z) => { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return w > 0 ? [off.left + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2 * off.width, off.top + (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2 * off.height] : null; };

  const visible = () => cfg.shown && is787() && (aligning || !scene() || (() => { try { return geofs.camera.currentModeName === 'cockpit'; } catch (e) { return false; } })());
  function paintPanel(pn) {
    const on = powered();
    night = on && (cfg.night === 'on' || (cfg.night === 'auto' && sunlight() < 0.35));
    const sig = JSON.stringify([night, on, SIG[pn.name] ? SIG[pn.name]() : 0]);
    gl.bindTexture(gl.TEXTURE_2D, pn.tex);
    if (sig === pn.sig) return;
    pn.sig = sig; g = pn.g;
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, pn.W, pn.H); DRAW[pn.name](pn.name);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pn.cv); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const af = gl.getExtension('EXT_texture_filter_anisotropic'); if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }
  const dots = [0, 1, 2, 3].map(i => {
    const d = document.createElement('div');
    d.textContent = i + 1;
    d.style.cssText = 'position:fixed;width:22px;height:22px;margin:-11px;border-radius:50%;background:#4dff6a;color:#000;font:bold 12px/22px Arial;text-align:center;z-index:999996;display:none;cursor:move;touch-action:none';
    d.onpointerdown = e => { e.preventDefault(); e.stopPropagation(); drag = { i }; };
    document.body.appendChild(d); return d;
  });
  function render() {
    const vis = visible();
    ov.style.display = vis ? 'block' : 'none';
    dots.forEach((d, i) => { d.style.display = vis && aligning ? 'block' : 'none'; d.style.left = P[selected].cur[i][0] * innerWidth + 'px'; d.style.top = P[selected].cur[i][1] * innerHeight + 'px'; });
    if (thrCmd !== null && window.controls && !(window.geofs && geofs.isPaused && geofs.isPaused())) controls.throttle = thrCmd;   // every frame, so the A/T never stutters
    if (braking && window.controls) controls.brakes = braking;
    if (!vis) return;
    const off = rectPx(), dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(off.width * dpr), h = Math.round(off.height * dpr);
    if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
    Object.assign(ov.style, { left: off.left + 'px', top: off.top + 'px', width: off.width + 'px', height: off.height + 'px', opacity: aligning ? 0.8 : 1 });
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    const sun = sunlight(), lit = v => 0.14 + 0.86 * v;
    Object.values(P).forEach(pn => {
      pn.V = viewMatrix(pn, off); if (!pn.V) return;
      gl.clear(gl.DEPTH_BUFFER_BIT);
      paintPanel(pn);
      const col = panelColour(pn), base = col.c.map(v => Math.min(1, v * lit(sun) / lit(col.sun)));
      gl.uniformMatrix4fv(U.V, false, pn.V); gl.uniform3fv(U.base, base); gl.uniform1f(U.amb, lit(sun)); gl.uniform1f(U.pw, powered() ? 1 : 0); gl.uniform2f(U.dim, pn.W, pn.H);
      drawMesh(pn.st, model(0, 0, 0));
      CT.forEach(c => { if (c.p === pn.name) drawControl(c); });
    });
  }

  /* ---------------- input: only clicks on a control are taken, the camera still drags elsewhere ---------------- */
  const foreign = e => e.target && e.target.closest && e.target.closest('button,input,select,textarea,a,label,[role=button],[style*="999"],#g787panel,#lls-panel,.geofs-list,.geofs-ui-bottom');
  function hit(e) {
    if (ov.style.display === 'none' || aligning || foreign(e)) return null;
    const off = rectPx(); let best = null, size = 1e9;
    CT.forEach(c => {
      const m = P[c.p].V; if (!m) return;
      const hw = c.r || c.w / 2, hh = c.r || c.h / 2, z = c.type === 'wheel' ? 20 : c.type === 'handle' ? 60 : c.id === 'gear.abrk' || c.id === 'isfd.baro' ? 33 : c.type === 'knob' ? c.h || 24 : c.type === 'at' ? 26 : c.type === 'lever' ? 28 : 11;
      const cy = c.y + (c.type === 'handle' ? c.dy() : 0), sy = c.type === 'handle' ? 34 : hh;
      const o = project(m, off, c.x, cy, z), u = project(m, off, c.x + hw, cy, z), v = project(m, off, c.x, cy + sy, z);
      if (!o || !u || !v) return;
      const ux = u[0] - o[0], uy = u[1] - o[1], vx = v[0] - o[0], vy = v[1] - o[1], det = ux * vy - uy * vx, dx = e.clientX - o[0], dy = e.clientY - o[1];
      const a = (dx * vy - dy * vx) / det, b = (dy * ux - dx * uy) / det;
      const inside = c.r ? Math.hypot(a, b) <= 1.1 : Math.abs(a) <= 1.06 && Math.abs(b) <= 1.06;
      if (inside && hw * sy < size) { size = hw * sy; best = { c, a, b }; }
    });
    return best;
  }
  const after = () => { save(); paintShim(); };
  const MECHANICAL = ['gear.handle', 'gear.altn', 'gear.ovrd', 'gear.abrk', 'mcp.fdL', 'mcp.fdR'];
  const dead = c => !powered() && !MECHANICAL.includes(c.id);
  function step(c, n) { if (!inst() || !n || dead(c)) return; try { c.turn(n); } catch (err) { console.error('[787 MCP]', err); } after(); }
  function press(c) { if (!inst() || dead(c)) return; flash[c.id] = Date.now() + 170; try { c.act(); } catch (err) { console.error('[787 MCP]', err); } after(); }
  let grab = null;
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  addEventListener('pointerdown', e => {
    if (aligning) {
      if (foreign(e)) return;
      const inQuad = q => q.reduce((r, a, i) => { const b = q[(i + 3) % 4], x = e.clientX / innerWidth, y = e.clientY / innerHeight; return (a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] ? !r : r; }, false);
      const pn = Object.values(P).reverse().find(p => inQuad(p.cur));
      if (pn) { selected = pn.name; drag = { all: true, x: e.clientX, y: e.clientY, c: pn.cur.map(p => p.slice()) }; swallow(e); }
      return;
    }
    const h = hit(e); if (!h) return;
    swallow(e);
    const { c, a, b } = h, side = (c.type === 'wheel' ? b : a) < 0 ? -1 : 1, mult = e.shiftKey ? 10 : 1;
    if (!c.turn) return press(c);
    grab = { c, x: e.clientX, y: e.clientY, side, mult, done: 0, moved: false, push: !!c.push && Math.hypot(a, b) < 0.42, t: 0 };
    if (!grab.push) grab.t = setTimeout(function rep() { if (grab && !grab.moved) { grab.done++; step(c, side * mult); grab.t = setTimeout(rep, 110); } }, 450);
  }, true);
  addEventListener('pointermove', e => {
    if (drag) {
      const q = P[selected].cur;
      if (drag.all) P[selected].cur = drag.c.map(p => [p[0] + (e.clientX - drag.x) / innerWidth, p[1] + (e.clientY - drag.y) / innerHeight]); else q[drag.i] = [e.clientX / innerWidth, e.clientY / innerHeight];
      return;
    }
    if (!grab) return;
    swallow(e);
    const d = grab.c.type === 'wheel' ? e.clientY - grab.y : e.clientX - grab.x, n = Math.trunc(d / 9);
    if (n) { grab.moved = true; clearTimeout(grab.t); grab.x += grab.c.type === 'wheel' ? 0 : n * 9; grab.y += grab.c.type === 'wheel' ? n * 9 : 0; step(grab.c, n * grab.mult); }
  }, true);
  const release = e => {
    drag = null;
    if (!grab) return;
    const k = grab; grab = null; clearTimeout(k.t);
    if (e.type === 'pointerup' && !k.moved && !k.done) { if (k.push) { if (!dead(k.c)) try { k.c.push(); } catch (err) { console.error(err); } after(); } else step(k.c, k.side * k.mult); }
  };
  addEventListener('pointerup', release, true); addEventListener('pointercancel', release, true);
  ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'].forEach(n => addEventListener(n, e => { if (hit(e)) swallow(e); }, true));
  addEventListener('wheel', e => { const h = hit(e); if (h && h.c.turn) { swallow(e); step(h.c, (e.deltaY < 0 || e.deltaX < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1)); } }, { capture: true, passive: false });

  /* ================= hidden stand-in for the old MCP PANEL ids, so other add-ons can still read and drive it ================= */
  const el = {};
  const SHIM = { 'btn-cmda': ['mcp.apL', () => s.apL], 'btn-cmdb': ['mcp.apR', () => s.apR], 'btn-thr': ['mcp.clbcon', () => s.thr === 'THR'], 'btn-speed': ['mcp.at', () => s.at && s.thr === 'SPD'],
    'btn-lnav': ['mcp.lnav', () => s.lat === 'LNAV'], 'btn-vnav': ['mcp.vnav', () => s.vert === 'VNAV'], 'btn-flch': ['mcp.flch', () => s.vert === 'FLCH'], 'btn-hdghold': ['mcp.hdgHold', () => s.lat === 'HOLD'],
    'btn-vs': ['mcp.vsfpa', () => s.vert === 'VS'], 'btn-althld': ['mcp.altHold', () => s.vert === 'ALT'], 'btn-loc': ['mcp.loc', () => s.locArm || s.lat === 'LOC'], 'btn-app': ['mcp.app', () => s.gsArm || s.vert === 'GS'],
    'btn-disengage': ['mcp.disengage'], 'btn-altintv': [], 'atsw': ['mcp.armL', () => s.at] };
  function buildShim() {
    const root = document.createElement('div');
    root.id = 'geofs-mcp-container'; root.style.display = 'none';
    const make = id => { const e = document.createElement('div'); e.id = id; el[id] = e; root.appendChild(e); return e; };
    Object.entries(SHIM).forEach(([id, [cid]]) => make(id).addEventListener(id === 'atsw' ? 'mousedown' : 'click', () => { if (id === 'atsw') { if (powered()) { setAT(!s.at); after(); } } else { const c = CT.find(k => k.id === cid); if (c) press(c); } }));
    ['fd-L', 'fd-R'].forEach(id => make(id).addEventListener('click', () => { const k = id === 'fd-L' ? 'fdL' : 'fdR'; s[k] = !s[k]; after(); }));
    ['ias', 'hdg', 'alt', 'vs'].forEach(k => { make('disp-' + k); make('wrap-' + k).addEventListener('wheel', e => { if (powered()) { turn[k](e.deltaY < 0 ? 1 : -1); after(); } }); });
    document.body.appendChild(root);
  }
  function paintShim() {
    Object.entries(SHIM).forEach(([id, [, lit]]) => el[id] && el[id].classList.toggle('on', powered() && !!(lit && lit())));
    ['L', 'R'].forEach(k => el['fd-' + k] && el['fd-' + k].classList.toggle('off', !s['fd' + k]));
    ['ias', 'hdg', 'alt', 'vs'].forEach(k => { if (el['disp-' + k]) el['disp-' + k].dataset.t = ' ' + (k === 'vs' && s.vert !== 'VS' ? '' : fmt[k]()); });
  }

  /* ================= other add-ons ================= */
  let cduHooked = false;
  function integrate() {
    const bus = (window.GFSBus = window.GFSBus || {}), on = id => el[id].classList.contains('on');
    bus.mcp = { fd: powered() && (s.fdL || s.fdR), at: s.at, apL: s.apL, apR: s.apR, lnav: on('btn-lnav'), vnav: on('btn-vnav'), flch: on('btn-flch'),
      hdgHold: on('btn-hdghold'), vs: on('btn-vs'), altHold: on('btn-althld'), loc: on('btn-loc'), app: on('btn-app'), thr: on('btn-thr'), spd: fmt.ias(), hdg: fmt.hdg(), alt: fmt.alt() };
    const e = cfg.efis.L;
    bus.mcpSel = { mins: e.mins, baro: e.std ? 1013 : e.baro, std: e.std, lat: s.lat, vert: s.vert, thr: s.thr, arm: s.gsArm ? 'APP' : s.locArm ? 'LOC' : null, vs: s.vs, mach: s.useMach ? s.mach : null };
    bus.fma = fma();
    const box = document.getElementById('geofs-mcp-container');
    if (box) box.dataset.bus = JSON.stringify({ fma: bus.fma, ils: ils && (s.lat === 'LOC' || s.locArm || s.gsArm || s.vert === 'GS') ? { th: ils.th, crs: ils.crs } : null,
      mins: e.mins, minsBaro: !!e.minsBaro, std: !!e.std, baro: e.baro, qfe: !!e.qfe, qfeRef: e.qfeRef || 0 });
    const cd = window.g787cdu;
    if (cd && !cduHooked) {            // retire the CDU script's flat MCP
      cduHooked = true;
      const old = (cd.surfaces || []).find(x => x.id === 'mcp');
      if (old) { try { old.el.remove(); (old.dots || []).forEach(d => d.remove()); Object.defineProperty(old, 'a', { get: () => [[], [], []], set() {}, configurable: true }); } catch (err) {} }
    }
  }

  /* ================= setup bar and loop ================= */
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:8px;bottom:112px;z-index:999995;display:none;gap:4px;font:12px Arial';
  document.body.appendChild(bar);
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label; b.style.cssText = 'background:#1b252d;color:#fff;border:1px solid #77808c;border-radius:4px;padding:4px 9px;font:12px Arial;cursor:pointer';
    b.onclick = () => { b.blur(); fn(b); }; bar.appendChild(b); return b;
  };
  button('787 MCP', () => { cfg.shown = !cfg.shown; save(); });
  button('Align', b => {
    if (aligning) {
      let ok = !!(scene() && window.Cesium);
      Object.values(P).forEach(pn => { pn.anchor = window.Cesium && scene() ? lock(pn) : null; ok = ok && !!pn.anchor; cfg.p[pn.name] = Object.assign(cfg.p[pn.name] || {}, { c: pn.cur, a: pn.anchor }); });
      aligning = false;
      toast(ok ? 'MCP LOCKED TO COCKPIT' : 'LOCK FAILED ON SOME PANELS, CHECK CORNER ORDER');
    } else { aligning = true; cfg.shown = true; }
    b.textContent = aligning ? 'Lock' : 'Align'; save();
  });
  button('Reset', () => { cfg.p = {}; Object.values(P).forEach(pn => { pn.cur = pn.def(); pn.anchor = pn.base = null; }); save(); });
  button('Night: ' + cfg.night, b => { cfg.night = cfg.night === 'auto' ? 'on' : cfg.night === 'on' ? 'off' : 'auto'; b.textContent = 'Night: ' + cfg.night; save(); });
  button('Match colour', () => { picking = true; toast('CLICK A BARE PART OF THE COCKPIT PANEL'); });
  button('Default colour', () => { delete cfg.panel; picking = false; save(); toast('DEFAULT PANEL COLOUR'); });
  addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyM') { cfg.shown = !cfg.shown; save(); } });

  window.g787mcp = { cfg, CT, panels: P, setAT: on => { if (powered()) { setAT(on); after(); } },
    debug: () => ({ autothrottle: atm() ? atm().status() : 'mod not found, MCP flies its own A/T', kias: kias(), target: speedTarget(), tuned: tunedILS(), NAV1: Object.fromEntries(Object.entries(V()).filter(([k]) => /^NAV1/.test(k))), navaid: navaid(), radioAlt: radio(), modes: { lat: s.lat, vert: s.vert, locArm: s.locArm, gsArm: s.gsArm, at: s.at, fd: s.fdL || s.fdR, land: s.land }, gsError: ils ? altNow() - gsAlt() : null }), AD: { lit: id => !!(el[id] && el[id].classList.contains('on')) } };
  window.g787core = { state: s };
  buildShim(); paintShim();
  let last = Date.now(), lastInst = null, hooked = false;
  const frame = () => { try { render(); if (pickAt) readPick(); } catch (e) { console.error('[787 MCP]', e); } };
  setInterval(() => {
    const now = Date.now(), dt = Math.min(0.5, (now - last) / 1000); last = now;
    const sc = scene();
    if (sc && sc.postRender && !hooked) { sc.postRender.addEventListener(frame); hooked = true; }
    const ok = is787();
    bar.style.display = ok ? 'flex' : 'none';
    if (!ok) { ov.style.display = 'none'; dots.forEach(d => { d.style.display = 'none'; }); thrCmd = null; braking = 0; if (atm() && atm().external) atm().drive(null); return; }
    try {
      hookUpdate(AP());
      if (inst() !== lastInst) {
        lastInst = inst(); Object.assign(s, { apL: false, apR: false, armL: false, armR: false, at: false, flare: false, locArm: false, gsArm: false, lat: 'SEL', vert: 'ALT', hdg: Math.round(hdgNow()), holdAlt: Math.round(altNow() / 100) * 100 });
        thrCmd = lastPos = ils = null; wp = 0; forget(); apSeenOn = !!(AP() && AP().on);
      }
      if (!powered()) depower();
      else if (window.controls && !(window.geofs && geofs.isPaused && geofs.isPaused())) { syncFromGeofs(); fly(dt); driveAtm(); autobrake(); mirrorSelections(); }
      if (powered() && inst().stalling && !onGround()) alerts.warn = 'STALL';
      if (!hooked) frame();
    } catch (e) { console.error('[787 MCP]', e); }
    try { paintShim(); integrate(); } catch (e) { console.error('[787 MCP]', e); }     // the PFD keeps updating even if the block above fails
  }, 100);
  console.log('[787 MCP] ready; external A/T mod ' + (atm() ? 'detected' : 'not detected yet'));
})();
