// ==UserScript==
// @name         GeoFS 787 Glass Cockpit + FMC (shared cockpit dim)
// @namespace    geofs-787-combined
// @version      1.3.0
// @description  Combined 787 glass cockpit and FMC/CDU/MFK. MFK control-panel backgrounds are transparent except white highlights; CDU screen remains unchanged. FMC overlays track the aircraft model transform using a full matrix inverse and retain their last valid position through transient projection failures.
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @match        https://*.geo-fs.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==


/* ================= 787 FMC / CDU / MFK ================= */
/*
 * SETUP (once per aircraft): cockpit view, click "787 CDU" (bottom left) > Align.
 * Drag the 4 dots of each surface onto the lower display and the two keypads, then click "Lock".
 * Ctrl+Alt+F shows / hides the whole thing. There is deliberately NO physical-keyboard input.
 * Page flow follows the Aerofly FS 787 preflight and QualityWings 787 tutorials.
 * V-speeds, VREF and thrust limits are approximations. GeoFS has no SID / STAR database.
 */
(function () {
  'use strict';
  if (window.__g787cdu) return;
  window.__g787cdu = true;

  /* ================= helpers ================= */
  const KEY = 'g787-cdu-v1';
  const D2R = Math.PI / 180, KGLB = 2.20462;
  const inst = () => (window.geofs && geofs.aircraft && geofs.aircraft.instance) || null;
  const vals = () => (window.geofs && geofs.animation && geofs.animation.values) || {};
  const acName = () => { const a = inst(); return String((a && ((a.aircraftRecord && a.aircraftRecord.name) || (a.definition && a.definition.name) || a.name)) || ''); };
  const is787 = () => /787|dreamliner|b78/i.test(acName()) || cfg.force;
  const inCockpit = () => { try { return geofs.camera.currentModeName === 'cockpit'; } catch (e) { return true; } };
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const me = () => { const a = inst(), l = a && a.llaLocation; return l ? { lat: l[0], lon: l[1] } : null; };
  const dist = (a, b) => {
    const h = Math.sin((b.lat - a.lat) * D2R / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin((b.lon - a.lon) * D2R / 2) ** 2;
    return 6880.13 * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  const brg = (a, b) => {
    const d = (b.lon - a.lon) * D2R;
    return (Math.atan2(Math.sin(d) * Math.cos(b.lat * D2R), Math.cos(a.lat * D2R) * Math.sin(b.lat * D2R) - Math.sin(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.cos(d)) / D2R + 360) % 360;
  };
  const fmtPos = p => {
    if (!p) return '---°--.- ----°--.-';
    const f = (v, a, b, w) => { const x = Math.abs(v), d = Math.floor(x); return (v >= 0 ? a : b) + pad(d, w) + '°' + ((x - d) * 60).toFixed(1).padStart(4, '0'); };
    return f(p.lat, 'N', 'S', 2) + ' ' + f(p.lon, 'E', 'W', 3);
  };

  /* ================= saved configuration + flight data ================= */
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
  const cfg = Object.assign({ shown: true, drawKeys: true, force: false, surf: {} }, saved.cfg);
  const fresh = () => ({
    refApt: '', gate: '', irs: null, origin: '', dest: '', rwy: '', coRte: '', flt: '', route: [], active: false,
    sid: '', trans: '', star: '', appr: '', arrTrans: '', arrRwy: '',
    fuel: 0, zfw: 0, resv: 0, ci: '', crz: 0, cg: 0, step: 'ICAO',
    sel: null, oat: null, to: 0, clb: 0, flaps: 0, accel: 1500, thr: 1500, toCg: 0, v1: 0, vr: 0, v2: 0,
    apprFlap: 0, apprSpd: 0, apprWt: 0, spdRestr: '250/10000', trAlt: 18000, fix: '', fixRad: '', userFix: {}
  });
  const F = Object.assign(fresh(), saved.fms);
  let backup = null, execPending = false, flexArmed = false, thrustTouched = false;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg, fms: F })); } catch (e) {} };

  // two CDUs: shared flight data, separate page / scratchpad / message
  const cdu = [0, 1].map(() => ({ page: 'IDENT', sub: 0, scratch: '', msg: '', show: 'CDU', def: null }));

  /* ================= data look-ups ================= */
  function lookup(s) {
    s = String(s || '').trim().toUpperCase();
    if (!s) return null;
    let m = s.match(/^([A-Z0-9]{2,6})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
    if (m && Math.abs(+m[2]) <= 90 && Math.abs(+m[3]) <= 180) return (F.userFix[m[1]] = { id: m[1], lat: +m[2], lon: +m[3] });
    if (F.userFix[s]) return F.userFix[s];
    try { const u = JSON.parse(localStorage.getItem('geofs-fmc-userfix') || '{}'); if (u[s]) return u[s]; } catch (e) {}
    const ap = window.geofs && geofs.mainAirportList;
    if (ap && ap[s]) return { id: s, lat: +ap[s][0], lon: +ap[s][1] };
    const nv = window.geofs && geofs.nav && geofs.nav.navaids;
    if (nv) for (const n of Object.values(nv)) {
      if (n && String(n.ident || n.id || n.icao || '').toUpperCase() === s) {
        const lat = +(n.lat !== undefined ? n.lat : n.latitude), lon = +(n.lon !== undefined ? n.lon : n.longitude);
        if (isFinite(lat) && isFinite(lon)) return { id: s, lat, lon };
      }
    }
    return null;
  }
  function nearRunways(apt) {
    const a = apt && lookup(apt), out = [];
    const nr = window.geofs && geofs.runways && geofs.runways.nearRunways;
    if (!a || !nr) return out;
    Object.values(nr).forEach(r => {
      const l = r && r.location;
      if (!l || dist(a, { lat: l[0], lon: l[1] }) > 4) return;
      [r.heading, r.heading + 180].forEach(h => {
        const id = pad((Math.round((((h % 360) + 360) % 360) / 10) % 36) || 36);
        if (isFinite(h) && out.indexOf(id) < 0) out.push(id);
      });
    });
    return out.sort();
  }

  /* ================= weights, speeds, thrust ================= */
  const unit = () => { try { return window.g787._t.S.fuelUnit === 'lb' ? 'lb' : 'kg'; } catch (e) { return 'kg'; } };
  const wtStr = kg => (kg * (unit() === 'lb' ? KGLB : 1) / 1000).toFixed(1);
  const wtParse = s => {
    if (!/^\d{1,3}(\.\d)?$/.test(s)) return null;
    const kg = Math.round(+s * 1000 / (unit() === 'lb' ? KGLB : 1));
    return kg >= 1000 && kg <= 300000 ? kg : null;
  };
  const modFuel = () => { try { const f = JSON.parse(localStorage.getItem('gfl_fuel2')); return f && f.left > 0 ? f.left / KGLB : 0; } catch (e) { return 0; } };
  const fuelKg = () => F.fuel || modFuel();
  const grossKg = () => (F.zfw && fuelKg() ? F.zfw + fuelKg() : 0);
  const defMass = () => { const a = inst(); return (a && a.definition && +a.definition.mass) || 0; };
  const vCalc = () => {
    const t = (grossKg() || defMass()) / 1000;
    if (!t || !F.flaps) return null;
    const v2 = Math.round(Math.max(130, 125 + (t - 130) * 0.38 + ({ 5: 6, 10: 3, 15: 0, 17: -2, 18: -3, 20: -4 })[F.flaps]));
    return { v1: v2 - 11, vr: v2 - 6, v2 };
  };
  const vref = flap => {
    const t = (F.apprWt || grossKg() || defMass()) / 1000;
    return t ? Math.round(Math.max(115, 115 + (t - 120) * 0.45) + (flap === 25 ? 5 : 0)) : 0;
  };
  const oat = () => {
    if (F.oat !== null) return F.oat;
    const a = inst(), alt = (a && a.llaLocation && a.llaLocation[2] * 3.28084) || 0;
    return Math.round(15 - 0.00198 * alt);
  };
  const derate = [1, 0.9, 0.8];
  function thrLimit() {
    let f = derate[F.to];
    if (F.sel !== null && F.sel > oat()) f = Math.max(0.75 * f, f * (1 - 0.0085 * Math.max(0, F.sel - Math.max(oat(), 30))));
    return Math.min(1, Math.sqrt(f));
  }
  function armThrust() {
    thrustTouched = true;
    const a = inst();
    flexArmed = !!(a && a.groundContact) && (F.to > 0 || F.sel !== null);
    window.GFSBus = window.GFSBus || {};
    window.GFSBus.thrust = () => (!thrustTouched ? null : {
      derate: flexArmed ? F.to : 0, assumed: flexArmed ? F.sel : null, flexOn: flexArmed && F.sel !== null,
      f1: Math.sqrt(derate[1]), f2: Math.sqrt(derate[2]), limit: flexArmed ? thrLimit() : 1, flexLimit: F.sel === null ? null : thrLimit()
    });
  }
  (function capLoop() {
    try {
      if (flexArmed && is787()) {
        if ((+vals().haglFeet || 0) > 1500) flexArmed = false;
        else {
          const lim = thrLimit(), a = inst();
          if (a.controls && a.controls.throttle > lim) a.controls.throttle = lim;
          (a.engines || []).forEach(e => { if (e.throttle > lim) e.throttle = lim; });
          if (window.controls && controls.throttle > lim) controls.throttle = lim;
        }
      }
    } catch (e) {}
    requestAnimationFrame(capLoop);
  })();

  /* ================= route ================= */
  const fullRoute = () => {
    const r = F.route.filter(w => w.lat !== undefined), d = lookup(F.dest);
    if (d && (!r.length || r[r.length - 1].id !== d.id)) r.push({ id: d.id, lat: d.lat, lon: d.lon });
    return r;
  };
  const activeIdx = () => {
    const p = me(), r = fullRoute();
    let best = 0, bd = 1e9;
    if (p) r.forEach((w, i) => { const d = dist(p, w); if (d < bd) { bd = d; best = i; } });
    return Math.min(r.length - 1, bd < 1.5 ? best + 1 : best);
  };
  // every route change goes through here so it can be erased until EXEC
  function modify(fn) {
    if (!backup) backup = JSON.stringify(F);
    fn();
    execPending = true;
  }
  function erase() { if (backup) Object.assign(F, JSON.parse(backup)); delete F.activating; backup = null; execPending = false; }
  function pushPlan() {
    const fp = window.geofs && geofs.flightPlan;
    if (!fp) return;
    if (!Array.isArray(fp.waypointArray)) fp.waypointArray = [];
    fp.waypointArray.length = 0;
    fullRoute().forEach(w => fp.waypointArray.push({ lat: w.lat, lon: w.lon, ident: w.id, type: 'FMC', alt: w.alt || undefined, spd: w.spd || undefined }));
    ['refreshWaypoints', 'updatePath', 'refresh', 'update'].forEach(n => { try { fp[n](); } catch (e) {} });
  }
  function exec() {
    if (!execPending) return;
    const routeChanged = !!backup;
    execPending = false; backup = null;
    if (F.activating) { F.active = true; delete F.activating; }
    if (routeChanged && F.active) pushPlan();
  }
  function share() {
    try {
      const S = window.g787._t.S;
      S.v1 = F.v1 ? String(F.v1) : ''; S.vr = F.vr ? String(F.vr) : ''; S.v2 = F.v2 ? String(F.v2) : '';
      S.flightNo = F.flt; S.departure = F.origin; S.transAlt = F.trAlt;
    } catch (e) {}
  }

  /* ================= field builders ================= */
  const T = (lab, val, o) => Object.assign({ lab, val }, o);
  const go = (c, page, sub) => () => { c.page = page; c.sub = sub || 0; };
  const nav = (c, label, page) => T('', label, { fn: go(c, page) });
  const invalid = c => { c.msg = 'INVALID ENTRY'; };
  // editable field: empty scratchpad copies down, DELETE clears, otherwise parse + store
  function field(c, lab, val, o) {
    return T(lab, val, Object.assign({}, o, {
      fn: () => {
        const s = c.scratch;
        if (!s) { if (o.copy !== undefined && o.copy !== '' && o.copy !== 0) c.scratch = String(o.copy); return; }
        if (s === 'DELETE') { if (o.del) { o.del(); c.scratch = ''; } else c.msg = 'INVALID DELETE'; return; }
        const r = o.parse(s);
        if (r === null || r === false) return c.msg || invalid(c);
        o.set(r); c.scratch = '';
      }
    }));
  }
  const re = x => s => (x.test(s) ? s : null);
  const intIn = (lo, hi) => s => (/^-?\d+$/.test(s) && +s >= lo && +s <= hi ? +s : null);
  const altParse = s => { const m = s.match(/^(FL)?(\d{2,5})$/); if (!m) return null; const n = m[1] || +m[2] <= 450 ? +m[2] * 100 : +m[2]; return n >= 1000 && n <= 43100 ? n : null; };
  const altStr = a => (a >= F.trAlt ? 'FL' + pad(Math.round(a / 100), 3) : String(a));
  const icao = c => s => { if (!/^[A-Z0-9]{4}$/.test(s)) return null; if (!lookup(s)) { c.msg = 'NOT IN DATA BASE'; return null; } return s; };
  const perfSet = k => v => { F[k] = v; execPending = true; };
  const perfMissing = () => !F.zfw || !fuelKg() || !F.resv || !F.ci || !F.crz;

  /* ================= pages =================
   * each returns { title, pages?, L:[6], R:[6], dash? }  */
  const PAGES = {
    IDENT: c => ({
      title: 'IDENT',
      L: [T('MODEL', (acName().match(/787-?(8|9|10)/) || ['787-9'])[0]), T('NAV DATA', '----------'), T('DRAG/FF', '+0.0/+0.0'),
        T('OP PROGRAM', '-------------'), T('OPC', ''), nav(c, '<INDEX', 'INDEX')],
      R: [T('ENGINES', 'GEnx-1B'), T('ACTIVE', 'GEOFS DB'), T('', 'BUILT-IN'), null, null, nav(c, 'POS INIT>', 'POS')],
      dash: true
    }),
    INDEX: c => ({
      title: 'INIT/REF INDEX',
      L: [nav(c, '<IDENT', 'IDENT'), nav(c, '<POS', 'POS'), nav(c, '<PERF', 'PERF'), nav(c, '<TAKEOFF', 'TAKEOFF'), nav(c, '<APPROACH', 'APPR'), nav(c, '<THRUST LIM', 'THRUST')],
      R: []
    }),
    POS: c => {
      const p = me(), ref = lookup(F.refApt), gps = p ? p.lat.toFixed(4) + '/' + p.lon.toFixed(4) : '';
      return {
        title: 'POS INIT',
        L: [null,
          field(c, 'REF AIRPORT', F.refApt || '----', { copy: F.refApt, parse: icao(c), set: v => { F.refApt = v; }, del: () => { F.refApt = ''; } }),
          F.refApt ? field(c, 'GATE', F.gate || '-----', { copy: F.gate, parse: re(/^[A-Z0-9]{1,5}$/), set: v => { F.gate = v; }, del: () => { F.gate = ''; } }) : null,
          T('UTC (GPS)', utc().slice(0, 4) + 'z'), null, nav(c, '<INDEX', 'INDEX')],
        R: [T('LAST POS', fmtPos(p), { small: 1 }), T('', ref ? fmtPos(ref) : '', { small: 1 }), null,
          T('GPS POS', fmtPos(p), { small: 1, fn: () => { if (!c.scratch) c.scratch = gps; } }),
          field(c, 'SET INERTIAL POS', F.irs ? fmtPos(F.irs) : '---°--.- ----°--.-', {
            small: 1, parse: s => { const m = s.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/); return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { lat: +m[1], lon: +m[2] } : null; },
            set: v => { F.irs = v; }, del: () => { F.irs = null; }
          }),
          nav(c, 'ROUTE>', 'RTE')],
        dash: true
      };
    },
    RTE: c => {
      const legs = F.route, pages = 1 + Math.max(1, Math.ceil((legs.length + 1) / 5));
      c.sub = Math.min(c.sub, pages - 1);
      const title = (backup ? 'MOD ' : F.active ? 'ACT ' : '') + 'RTE 1';
      const left = backup ? T('', '<ERASE', { fn: erase }) : nav(c, '<INDEX', 'INDEX');
      const right = F.active ? nav(c, 'PERF INIT>', 'PERF') : T('', 'ACTIVATE>', { fn: () => {
        if (!F.origin || !F.dest) { c.msg = 'ENTER ORIGIN/DEST'; return; }
        modify(() => { F.activating = true; });
      } });
      const rt = (lab, k, parse, ph) => field(c, lab, F[k] || ph, { copy: F[k], parse, box: ph[0] === '□', set: v => modify(() => { F[k] = v; }), del: () => modify(() => { F[k] = ''; }) });
      if (!c.sub) return {
        title, pages,
        L: [rt('ORIGIN', 'origin', icao(c), '□□□□'), rt('RUNWAY', 'rwy', re(/^\d{2}[LRC]?$/), '-----'), null, null, null, left],
        R: [rt('DEST', 'dest', icao(c), '□□□□'), rt('CO ROUTE', 'coRte', re(/^[A-Z0-9]{1,10}$/), '----------'), rt('FLT NO', 'flt', re(/^[A-Z0-9]{1,8}$/), '--------'), null, null, right],
        dash: true
      };
      const L = [], R = [], base = (c.sub - 1) * 5;
      for (let i = 0; i < 5; i++) {
        const idx = base + i, w = legs[idx], isNew = idx === legs.length;
        if (!w && !isNew) continue;
        L[i] = field(c, i ? '' : 'VIA', w ? w.via : '-----', {
          parse: re(/^(DIRECT|[A-Z0-9]{1,6})$/), set: v => modify(() => { if (w) w.via = v; else legs.push({ via: v, id: '' }); })
        });
        R[i] = field(c, i ? '' : 'TO', w ? w.id || '□□□□□' : '-----', {
          copy: w && w.id, box: w && !w.id,
          parse: s => { const f = lookup(s); if (!f) c.msg = 'NOT IN DATA BASE'; return f; },
          set: f => modify(() => { const n = { via: (w && w.via) || 'DIRECT', id: f.id, lat: f.lat, lon: f.lon }; if (w) legs[idx] = n; else legs.push(n); }),
          del: w ? () => modify(() => { legs.splice(idx, 1); }) : null
        });
      }
      L[5] = left; R[5] = right;
      return { title, pages, L, R, dash: true };
    },
    DEPARR: c => ({
      title: 'DEP/ARR INDEX',
      L: [F.origin ? nav(c, '<DEP', 'DEP') : null, null, null, null, null, nav(c, '<INDEX', 'INDEX')],
      R: [F.origin ? T(F.origin, 'ARR>', { fn: go(c, 'ARR') }) : null, F.dest ? T(F.dest, 'ARR>', { fn: go(c, 'ARR') }) : null, null, null, null, nav(c, 'ROUTE>', 'RTE')],
      dash: true
    }),
    DEP: c => {
      const L = [], R = [], list = nearRunways(F.origin);
      const shown = F.rwy ? [F.rwy] : list.slice(c.sub * 4, c.sub * 4 + 4);
      const word = (lab, k) => field(c, lab, F[k] || '------', { copy: F[k], parse: re(/^[A-Z0-9]{2,7}$/), set: v => modify(() => { F[k] = v; }), del: () => modify(() => { F[k] = ''; }) });
      L[0] = word('SIDS', 'sid'); L[1] = F.sid ? word('TRANS', 'trans') : null;
      shown.forEach((r, i) => { R[i] = T(i ? '' : 'RUNWAYS', r + (F.rwy === r ? ' <SEL>' : ''), { fn: () => modify(() => { F.rwy = F.rwy === r ? '' : r; }) }); });
      R[4] = field(c, 'MANUAL RWY', F.rwy || '---', { parse: re(/^\d{2}[LRC]?$/), set: v => modify(() => { F.rwy = v; }), del: () => modify(() => { F.rwy = ''; }) });
      L[5] = nav(c, '<INDEX', 'DEPARR'); R[5] = nav(c, 'ROUTE>', 'RTE');
      return { title: (F.origin || '----') + ' DEPARTURES', pages: F.rwy ? 1 : Math.max(1, Math.ceil(list.length / 4)), L, R, dash: true };
    },
    ARR: c => {
      const word = (lab, k, x) => field(c, lab, F[k] || '------', { copy: F[k], parse: re(x || /^[A-Z0-9]{2,7}$/), set: v => modify(() => { F[k] = v; }), del: () => modify(() => { F[k] = ''; }) });
      return {
        title: (F.dest || '----') + ' ARRIVALS',
        L: [word('STARS', 'star'), word('TRANS', 'arrTrans'), null, null, null, nav(c, '<INDEX', 'DEPARR')],
        R: [word('APPROACHES', 'appr'), word('RUNWAY', 'arrRwy', /^\d{2}[LRC]?$/), null, null, null, nav(c, 'ROUTE>', 'RTE')],
        dash: true
      };
    },
    LEGS: c => {
      const r = fullRoute(), pages = Math.max(1, Math.ceil(r.length / 5));
      c.sub = Math.min(c.sub, pages - 1);
      const L = [], R = [], mid = [], act = activeIdx(), base = c.sub * 5;
      for (let i = 0; i < 5; i++) {
        const idx = base + i, w = r[idx];
        if (!w && !(idx === r.length)) continue;
        const real = w && F.route.indexOf(w), prev = idx ? r[idx - 1] : me();
        L[i] = T(w && prev ? pad(Math.round(brg(prev, w)) % 360, 3) + '°' : '', w ? w.id : '-----', {
          col: w && idx === act ? '#ff5cf0' : null,
          fn: () => {
            const s = c.scratch;
            if (!s) { if (w) c.scratch = w.id; return; }
            const at = w ? F.route.indexOf(w) : F.route.length;
            if (s === 'DELETE') { if (w && at >= 0) { modify(() => F.route.splice(at, 1)); c.scratch = ''; } else c.msg = 'INVALID DELETE'; return; }
            const f = lookup(s);
            if (!f) { c.msg = 'NOT IN DATA BASE'; return; }
            const later = F.route.findIndex((x, k) => k > at && x.id === f.id);
            const pos = at < 0 ? F.route.length : at;
            modify(() => { if (later > 0) F.route.splice(pos, later - pos); else F.route.splice(pos, 0, { via: 'DIRECT', id: f.id, lat: f.lat, lon: f.lon }); });
            c.scratch = '';
          }
        });
        if (w && prev) mid[i] = Math.round(dist(prev, w)) + 'NM';
        if (w && real >= 0) R[i] = field(c, '', (w.spd || '---') + '/' + (w.alt ? altStr(w.alt) : '------'), {
          parse: s => { const m = s.match(/^(\d{3})?(?:\/)?((?:FL)?\d{3,5})?$/); if (!m || (!m[1] && !m[2])) return null; const q = s.indexOf('/') < 0 && /^\d{3}$/.test(s) ? { spd: +s } : { spd: m[1] ? +m[1] : w.spd, alt: m[2] ? altParse(m[2]) : w.alt }; return q.alt === null ? null : q; },
          set: q => modify(() => Object.assign(w, q)), del: () => modify(() => { delete w.spd; delete w.alt; })
        });
      }
      L[5] = backup ? T('', '<ERASE', { fn: erase }) : nav(c, '<RTE 2 LEGS', 'NA'); R[5] = nav(c, 'RTE DATA>', 'NA');
      return { title: (backup ? 'MOD ' : F.active ? 'ACT ' : '') + 'RTE 1 LEGS', pages, L, R, mid, dash: true };
    },
    PERF: c => {
      const g = grossKg(), mass = defMass();
      const wt = (lab, k, val, sug) => field(c, lab, val, { copy: sug ? wtStr(sug) : '', box: val[0] === '□', parse: wtParse, set: perfSet(k), del: () => { F[k] = 0; } });
      return {
        title: 'PERF INIT',
        L: [field(c, 'GR WT', g ? wtStr(g) : '□□□.□', {
              copy: g ? wtStr(g) : mass ? wtStr(mass) : '', box: !g, parse: wtParse,
              set: v => { if (!fuelKg() || v <= fuelKg()) { c.msg = 'ENTER FUEL FIRST'; return; } F.zfw = v - fuelKg(); execPending = true; }
            }),
          wt('FUEL', 'fuel', fuelKg() ? wtStr(fuelKg()) + (F.fuel ? '' : ' SENSED') : '□□□.□', modFuel()),
          wt('ZFW', 'zfw', F.zfw ? wtStr(F.zfw) : '□□□.□', mass && fuelKg() ? mass - fuelKg() : 0),
          wt('RESERVES', 'resv', F.resv ? wtStr(F.resv) : '□□□.□', 0), null, nav(c, '<INDEX', 'INDEX')],
        R: [field(c, 'CRZ ALT', F.crz ? altStr(F.crz) : '□□□□□', { copy: F.crz && altStr(F.crz), box: !F.crz, parse: altParse, set: perfSet('crz') }),
          field(c, 'COST INDEX', F.ci || '□□□□', { copy: F.ci, box: !F.ci, parse: s => (intIn(0, 2000)(s) === null ? null : s), set: perfSet('ci') }),
          field(c, 'CRZ CG', (F.cg || 30) + '.0%', { copy: F.cg || 30, parse: intIn(5, 45), set: perfSet('cg') }),
          field(c, 'STEP SIZE', F.step, { parse: s => (s === 'ICAO' || intIn(0, 9000)(s) !== null ? s : null), set: perfSet('step') }),
          null, nav(c, 'THRUST LIM>', 'THRUST')],
        dash: true
      };
    },
    THRUST: c => {
      const rating = (label, key, n) => T('', key === 'to' ? '<' + label : label + '>', {
        tag: F[key] === n ? (key === 'to' ? '<SEL>' : '<ARM>') : '',
        fn: () => { F[key] = n; if (key === 'to') armThrust(); }
      });
      return {
        title: 'THRUST LIM',
        L: [field(c, 'SEL', F.sel !== null ? F.sel + '°C' : '--°C', {
              copy: F.sel, parse: s => { const n = intIn(-50, 75)(s); if (n !== null && n < oat()) return null; return n; },
              set: v => { F.sel = v; armThrust(); }, del: () => { F.sel = null; armThrust(); }
            }),
          rating('TO', 'to', 0), rating('TO 1', 'to', 1), rating('TO 2', 'to', 2), null, nav(c, '<INDEX', 'INDEX')],
        R: [field(c, 'OAT', oat() + '°C', { copy: oat(), parse: intIn(-60, 60), set: v => { F.oat = v; }, del: () => { F.oat = null; } }),
          rating('CLB', 'clb', 0), rating('CLB 1', 'clb', 1), rating('CLB 2', 'clb', 2), T('TO N1', (100 * thrLimit()).toFixed(1) + '%'), nav(c, 'TAKEOFF>', 'TAKEOFF')],
        dash: true
      };
    },
    TAKEOFF: c => {
      c.sub = Math.min(c.sub, 1);
      const num = (lab, k, lo, hi, suf) => field(c, lab, F[k] + suf, { copy: F[k], parse: intIn(lo, hi), set: v => { F[k] = v; } });
      if (c.sub === 1) return {
        title: 'TAKEOFF REF', pages: 2,
        L: [T('RUNWAY', F.rwy ? 'RW' + F.rwy : '-----'), num('THR REDUCTION', 'thr', 400, 9999, 'FT'), null, null, null, nav(c, '<INDEX', 'INDEX')],
        R: [T('TO THRUST', ['TO', 'TO 1', 'TO 2'][F.to]), T('CLB THRUST', ['CLB', 'CLB 1', 'CLB 2'][F.clb]), null, null, null, nav(c, 'THRUST LIM>', 'THRUST')],
        dash: true
      };
      const sug = vCalc();
      const spd = (lab, k) => field(c, lab, F[k] ? F[k] + 'KT' : sug ? String(sug[k]) : '---', {
        small: !F[k], copy: F[k] || (sug && sug[k]), parse: intIn(90, 220), set: v => { F[k] = v; }, del: () => { F[k] = 0; }
      });
      return {
        title: 'TAKEOFF REF', pages: 2,
        L: [field(c, 'FLAP/ACCEL HT', (F.flaps || '□□') + '/' + F.accel + 'FT', {
              copy: F.flaps || 5, box: !F.flaps,
              parse: s => { const m = s.match(/^(\d{1,2})?(?:\/(\d{3,4}))?$/); if (!m || (!m[1] && !m[2]) || (m[1] && [5, 10, 15, 17, 18, 20].indexOf(+m[1]) < 0)) return null; return m; },
              set: m => { if (m[1] && +m[1] !== F.flaps) { F.flaps = +m[1]; F.v1 = F.vr = F.v2 = 0; } if (m[2]) F.accel = +m[2]; }
            }),
          T('E/O ACCEL HT', '1000FT'),
          field(c, 'CG TRIM', F.toCg ? F.toCg + '%  ' + (8 - F.toCg / 8).toFixed(2) : '□□%', { copy: F.toCg || F.cg || 24, box: !F.toCg, parse: intIn(5, 45), set: v => { F.toCg = v; } }),
          null, null, nav(c, '<INDEX', 'INDEX')],
        R: [spd('V1', 'v1'), spd('VR', 'vr'), spd('V2', 'v2'), T('GR WT', grossKg() ? wtStr(grossKg()) : '---.-'), null,
          perfMissing() ? nav(c, 'PERF INIT>', 'PERF') : !F.active ? nav(c, 'ROUTE>', 'RTE') : nav(c, 'THRUST LIM>', 'THRUST')],
        dash: true
      };
    },
    APPR: c => {
      const wt = F.apprWt || grossKg();
      const sug = (flap, lab) => T(lab, vref(flap) ? flap + '°  ' + vref(flap) + 'KT' : '---', { fn: () => { if (!c.scratch && vref(flap)) c.scratch = flap + '/' + vref(flap); } });
      return {
        title: 'APPROACH REF',
        L: [field(c, 'GROSS WT', wt ? wtStr(wt) : '□□□.□', { copy: wt ? wtStr(wt) : '', box: !wt, parse: wtParse, set: v => { F.apprWt = v; }, del: () => { F.apprWt = 0; } }),
          T(F.dest + (F.arrRwy || ''), F.appr || ''), null, null, null, nav(c, '<INDEX', 'INDEX')],
        R: [sug(25, 'FLAPS  VREF'), sug(30, ''), null,
          field(c, 'FLAP/SPEED', F.apprFlap ? F.apprFlap + '/' + F.apprSpd : '--/---', {
            parse: s => { const m = s.match(/^(25|30)\/(\d{3})$/); return m && +m[2] >= 100 && +m[2] <= 200 ? m : null; },
            set: m => { F.apprFlap = +m[1]; F.apprSpd = +m[2]; }, del: () => { F.apprFlap = F.apprSpd = 0; }
          }),
          null, nav(c, 'THRUST LIM>', 'THRUST')],
        dash: true
      };
    },
    VNAV: c => {
      c.sub = Math.min(c.sub, 2);
      const name = ['CLB', 'CRZ', 'DES'][c.sub];
      const alt = field(c, 'CRZ ALT', F.crz ? altStr(F.crz) : '□□□□□', { copy: F.crz && altStr(F.crz), box: !F.crz, parse: altParse, set: perfSet('crz') });
      return {
        title: (F.active ? 'ACT ' : '') + 'ECON ' + name, pages: 3,
        L: [c.sub < 2 ? alt : null, T('ECON SPD', c.sub === 1 ? '.850' : c.sub ? '.850/290' : '320/.850'),
          c.sub === 1 ? null : field(c, 'SPD RESTR', F.spdRestr || '---/-----', { copy: F.spdRestr, parse: re(/^\d{3}\/\d{4,5}$/), set: v => { F.spdRestr = v; }, del: () => { F.spdRestr = ''; } }),
          null, null, nav(c, '<INDEX', 'INDEX')],
        R: [field(c, 'TRANS ALT', String(F.trAlt), { copy: F.trAlt, parse: intIn(3000, 25000), set: v => { F.trAlt = v; } }), T('COST INDEX', F.ci || '---')],
        dash: true
      };
    },
    PROG: c => {
      const r = fullRoute(), i = activeIdx(), w = r[i], p = me(), gs = +vals().groundSpeedKnt || +vals().kias || 0;
      let dd = w && p ? dist(p, w) : 0;
      const dn = dd;
      for (let k = i; k < r.length - 1; k++) dd += dist(r[k], r[k + 1]);
      const eta = d => (w && gs > 40 ? utc(d / gs * 3600).slice(0, 4) + 'z' : '----z');
      return {
        title: 'PROGRESS',
        L: [T('TO', w ? w.id : '-----', { col: '#ff5cf0' }), T('NEXT', r[i + 1] ? r[i + 1].id : '-----'), T('DEST', F.dest || '----'),
          T('FUEL', fuelKg() ? wtStr(fuelKg()) : '---.-'), null, nav(c, '<POS REPORT', 'NA')],
        R: [T('DTG    ETA', w ? Math.round(dn) + '  ' + eta(dn) : '---'), null, T('DTG    ETA', w ? Math.round(dd) + '  ' + eta(dd) : '---')],
        dash: true
      };
    },
    FIX: c => {
      const f = lookup(F.fix), p = me();
      return {
        title: 'FIX INFO',
        L: [field(c, 'FIX', F.fix || '-----', { copy: F.fix, parse: s => (lookup(s) ? lookup(s).id : ((c.msg = 'NOT IN DATA BASE'), null)), set: v => { F.fix = v; }, del: () => { F.fix = ''; F.fixRad = ''; } }),
          field(c, 'BRG/DIS', F.fixRad || '---/---', { parse: re(/^(\d{3}(\/\d{1,3})?|\/\d{1,3})$/), set: v => { F.fixRad = v; }, del: () => { F.fixRad = ''; } }),
          null, null, null, nav(c, '<INDEX', 'INDEX')],
        R: [T('BRG/DIS FR', f && p ? pad(Math.round(brg(f, p)) % 360, 3) + '/' + Math.round(dist(f, p)) : '---/---')],
        dash: true
      };
    },
    NA: c => ({ title: 'NOT AVAILABLE', L: [null, null, null, null, null, nav(c, '<INDEX', 'INDEX')], R: [], dash: true })
  };

  /* ================= keys ================= */
  function modeKey(c, k) {
    c.show = 'CDU';
    if (k === 'INITREF') {
      const a = inst();
      return go(c, !F.refApt && !F.origin ? 'IDENT' : a && !a.groundContact ? 'APPR' : perfMissing() ? 'PERF' : 'TAKEOFF')();
    }
    go(c, PAGES[k] ? k : 'NA')();
  }
  function press(side, k) {
    const c = cdu[side];
    if (['SYS', 'INFO', 'CHKL', 'COMM', 'ND', 'CDU'].indexOf(k) >= 0) { c.show = k; return; }
    if (c.show !== 'CDU') return;
    if (k === 'EXEC') return exec();
    if (k === 'PREV' || k === 'NEXT') {
      const n = (c.def && c.def.pages) || 1;
      c.sub = (c.sub + (k === 'NEXT' ? 1 : n - 1)) % n;
      return;
    }
    if (k === 'CLR') { if (c.msg) c.msg = ''; else c.scratch = c.scratch === 'DELETE' ? '' : c.scratch.slice(0, -1); return; }
    c.msg = '';
    if (k === 'ENTER') {      // put the scratchpad into the first empty boxed field
      const d = c.def, f = d && d.L.concat(d.R).find(x => x && x.box && x.fn);
      if (f && c.scratch) f.fn();
      return;
    }
    if (k === 'DEL') { if (!c.scratch) c.scratch = 'DELETE'; return; }
    if (c.scratch === 'DELETE') c.scratch = '';
    if (k === '+/-') {
      const l = c.scratch.slice(-1);
      c.scratch = l === '-' ? c.scratch.slice(0, -1) + '+' : l === '+' ? c.scratch.slice(0, -1) + '-' : c.scratch + '-';
    } else c.scratch += k === 'SP' ? ' ' : k;
    c.scratch = c.scratch.slice(0, 24);
  }

  /* ================= drawing ================= */
  const FONT = '"Roboto Condensed","Arial Narrow",Arial,sans-serif';
  const utc = off => { const d = new Date(Date.now() + (off || 0) * 1000); return pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); };
  const text = (g, s, x, y, size, col, align) => { g.font = size + 'px ' + FONT; g.fillStyle = col || '#fff'; g.textAlign = align || 'left'; g.fillText(s, x, y); };
  // MFK control-panel surfaces are transparent; white pressed/highlighted keys remain visible.
  function controlPanelFill(fill) {
    if (typeof fill !== 'string') return fill;
    const m = fill.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      let hex = m[1];
      if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
      const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
      if (rgb.every(v => v >= 200)) return fill;
    }
    return 'rgba(0,0,0,0)';
  }
  const box = (g, x, y, w, h, fill, stroke, lw) => { if (fill) { g.fillStyle = fill; g.fillRect(x, y, w, h); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1.5; g.strokeRect(x, y, w, h); } };
  const flash = {};

  function button(g, s, hits, id, x, y, w, h, lines, fn, o) {
    o = o || {};
    const down = flash[s + id] > Date.now();
    box(g, x, y, w, h, down ? '#c9ced6' : o.fill || '#8b8d8c', o.stroke || '#d7d9d8', 1.5);
    lines.forEach((l, i) => text(g, l, x + w / 2, y + h / 2 + 5 + (i - (lines.length - 1) / 2) * 14, o.size || 15, down ? '#000' : '#fff', 'center'));
    hits.push({ x, y, w, h, id: s + id, fn });
  }

  const LSY = [71, 111, 152, 192, 233, 274];
  function drawCDU(g, side, ox, hits) {
    const c = cdu[side], id = 'cdu' + side;
    if (c.show === 'ND') { c.def = null; return; }      // reveal whatever is on the glass underneath
    g.save(); g.translate(ox, 0);
    box(g, 0, 0, 420, 548, '#777c8d');
    const d = new Date();
    text(g, utc().slice(0, 2) + ':' + utc().slice(2) + ' z', 8, 17, 17);
    text(g, pad(d.getUTCDate()) + ' ' + 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2), 412, 17, 17, '#fff', 'right');
    box(g, 42, 23, 331, 265, '#1b252d', '#aeb3bc', 1);
    if (c.show !== 'CDU') {
      c.def = null;
      text(g, c.show, 208, 60, 18, '#fff', 'center');
      text(g, 'NOT MODELLED. PRESS CDU ON THE MFK.', 208, 150, 14, '#fff', 'center');
      g.restore(); return;
    }
    const def = (PAGES[c.page] || PAGES.IDENT)(c);
    c.def = def;
    text(g, def.title, 208, 40, 17, '#fff', 'center');
    if (def.pages > 1) text(g, (c.sub + 1) + '/' + def.pages, 366, 40, 14, '#fff', 'right');
    const hitsL = [];
    for (let i = 0; i < 6; i++) {
      const y = LSY[i];
      [['L', 7, 50, 'left', 27, 36], ['R', 383, 366, 'right', 374, 383]].forEach(([s, bx, tx, al, a, b]) => {
        const f = def[s][i];
        if (f) {
          box(g, bx, y - 15, 20, 30, flash[id + s + i] > Date.now() ? '#e8ecf0' : '#8b8d8c', '#3f434a', 2);
          g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(a + 2, y); g.lineTo(b - 1, y); g.stroke();
          if (f.lab) text(g, f.lab, tx, y - 11, 12, '#fff', al);
          if (f.val !== undefined && f.val !== null) text(g, String(f.val), tx, y + 7, f.small ? 13 : 17, f.col || '#fff', al);
          if (f.tag) text(g, f.tag, s === 'L' ? 130 : 290, y + 7, 14, '#35ff6a', al);
          if (f.fn) hitsL.push({ x: s === 'L' ? ox : ox + 215, y: y - 19, w: 205, h: 39, id: id + s + i, fn: () => { c.msg = ''; f.fn(); } });
        } else box(g, bx, y - 15, 20, 30, null, '#57b7e8', 1.5);
      });
      if (def.mid && def.mid[i]) text(g, def.mid[i], 208, y + 7, 15, '#fff', 'center');
    }
    if (def.dash) { g.setLineDash([7, 4]); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(50, 252); g.lineTo(366, 252); g.stroke(); g.setLineDash([]); }
    hits.push(...hitsL);
    box(g, 57, 292, 295, 26, '#1b252d', '#d7d9d8', 1.5);
    text(g, c.msg || c.scratch, 64, 311, 17, '#fff');

    const rows = [[['INIT', 'REF', 'INITREF'], ['RTE'], ['DEP', 'ARR', 'DEPARR'], ['ALTN'], ['VNAV']],
      [['FIX'], ['LEGS'], ['HOLD'], ['FMC', 'COMM', 'FMCCOMM'], ['PROG']],
      [['NAV', 'RAD', 'NAVRAD'], ['OFST'], ['RTA']]];
    const hb = [];
    rows.forEach((r, ri) => r.forEach((k, ci) => {
      const key = k.length === 3 ? k[2] : k[0], lines = k.length === 3 ? k.slice(0, 2) : k;
      button(g, id, hb, key, 2 + ci * 51, 322 + ri * 34, 49, 32, lines, () => modeKey(c, key));
    }));
    button(g, id, hb, 'EXEC', 358, 322, 49, 32, ['', 'EXEC'], () => press(side, 'EXEC'));
    box(g, 366, 327, 33, 5, execPending ? '#ffd84a' : '#4a4d55');
    button(g, id, hb, 'PREV', 306, 390, 49, 32, ['PREV', 'PAGE'], () => press(side, 'PREV'));
    button(g, id, hb, 'NEXT', 358, 390, 49, 32, ['NEXT', 'PAGE'], () => press(side, 'NEXT'));
    hb.forEach(h => { h.x += ox; });
    hits.push(...hb);
    g.restore();
  }

  function drawMFK(g, side, hits, aligning) {
    const c = cdu[side], id = 'mfk' + side, visible = cfg.drawKeys || aligning;
    if (visible) box(g, 0, 0, 215, 548, 'rgba(0,0,0,0)', '#5a5e63', 2);
    const key = (k, cx, cy, w, h, lines, o) => {
      o = o || {};
      const x = cx - w / 2, y = cy - h / 2, down = flash[id + k] > Date.now();
      hits.push({ x, y, w, h, id: id + k, fn: () => press(side, k) });
      if (!visible) { if (down) box(g, x, y, w, h, 'rgba(255,255,255,.35)'); return; }
      g.fillStyle = controlPanelFill(down ? '#d9dde2' : '#111214'); g.strokeStyle = '#54585d'; g.lineWidth = 1.5; g.beginPath();
      if (o.round) g.arc(cx, cy, w / 2, 0, 7); else g.rect(x, y, w, h);
      g.fill(); g.stroke();
      const ink = down ? '#000' : '#fff';
      lines.forEach((l, i) => text(g, l, cx, cy + 5 + (i - (lines.length - 1) / 2) * (o.gap || 12), o.size || 13, ink, 'center'));
      if (o.ring) { g.strokeStyle = ink; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, 9, 0, 7); g.stroke(); }
    };
    if (visible) text(g, 'LOWER MFD', 107, 14, 13, '#c9ccd0', 'center');
    [['SYS', 'CDU', 'INFO'], ['CHKL', 'COMM', 'ND']].forEach((r, ri) => r.forEach((k, i) => key(k, 51 + i * 54, 39 + ri * 37, 46, 24, [k])));
    if (visible) box(g, 51 + 54 * ['SYS', 'CDU', 'INFO'].indexOf(c.show) - 19, 30, 38, 18, null, ['SYS', 'CDU', 'INFO'].indexOf(c.show) >= 0 ? '#fff' : 'transparent');
    const nx = side ? 109 : 30, ex = side ? 53 : 162;
    [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['.', '0', '+/-']].forEach((r, ri) => r.forEach((k, i) => key(k, nx + i * 36, 136 + ri * 34, 32, 32, [k], { round: 1, size: 15 })));
    key('ENTER', ex, 187, 40, 70, ['E', 'N', 'T', 'E', 'R'], { gap: 12, size: 12 });
    ['ABCDE', 'FGHIJ', 'KLMNO', 'PQRST', 'UVWXY', ['Z', 'SP', 'DEL', '/', 'CLR']].forEach((r, ri) => {
      Array.from(r).forEach((k, i) => key(k, 34 + i * 34.3, 292 + ri * 33.6, 29, 23, [k], { ring: 'ENSW'.indexOf(k) >= 0 }));
    });
    if (visible) box(g, 143, 489, 28, 4, execPending ? '#ffd84a' : '#0c0d0e');
    key('PREV', 32, 523, 48, 28, ['PREV', 'PAGE']);
    key('NEXT', 87, 523, 48, 28, ['NEXT', 'PAGE']);
    key('EXEC', 157, 523, 70, 40, ['EXEC'], { size: 15 });
  }

  /* ================= surfaces: 3D-locked, clickable quads ================= */
  const DEFS = { mfd: { w: 840, h: 548, at: [0.5, 0.42] }, mfkL: { w: 215, h: 548, at: [0.2, 0.11] }, mfkR: { w: 215, h: 548, at: [0.8, 0.11] } };
  let aligning = false, drag = null;

  function defaultCorners(d) {
    const W = window.innerWidth, H = window.innerHeight, w = W * d.at[1], h = w * d.h / d.w;
    const x = W * d.at[0] - w / 2, y = Math.max(10, H - h - 20);
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(p => [p[0] / W, p[1] / H]);
  }
  // projective transform s -> d
  function homography(s, d) {
    const A = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = s[i], [u, v] = d[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let i = 0; i < 8; i++) {
      let p = i;
      for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-9) return null;
      [A[i], A[p]] = [A[p], A[i]];
      for (let r = 0; r < 8; r++) {
        if (r === i) continue;
        const f = A[r][i] / A[i][i];
        for (let k = i; k < 9; k++) A[r][k] -= f * A[i][k];
      }
    }
    return A.map((r, i) => r[8] / r[i]);
  }
  const src = d => [[0, 0], [d.w, 0], [d.w, d.h], [0, d.h]];
  const px = s => s.cur.map(p => [p[0] * window.innerWidth, p[1] * window.innerHeight]);

  const surfaces = Object.keys(DEFS).map(id => {
    const d = DEFS[id], el = document.createElement('div'), cv = document.createElement('canvas');
    el.style.cssText = 'position:fixed;left:0;top:0;transform-origin:0 0;z-index:999980;display:none;cursor:pointer;touch-action:none;width:' + d.w + 'px;height:' + d.h + 'px';
    cv.width = d.w * 2; cv.height = d.h * 2; cv.style.cssText = 'width:100%;height:100%;display:block';
    el.appendChild(cv);
    const c = cfg.surf[id] || {};
    const s = { id, d, el, g: cv.getContext('2d'), c: c.c || defaultCorners(d), a: c.a || null, eye: c.eye || null, cur: null, hits: [], dots: [], behind: false };
    s.cur = s.c;
    ['mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'wheel'].forEach(n => el.addEventListener(n, e => e.stopPropagation()));
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      if (aligning) { drag = { s, all: true, x: e.clientX, y: e.clientY, c: s.c.map(p => p.slice()) }; return; }
      const H = homography(px(s), src(d));
      if (!H) return;
      const w = H[6] * e.clientX + H[7] * e.clientY + 1;
      const x = (H[0] * e.clientX + H[1] * e.clientY + H[2]) / w, y = (H[3] * e.clientX + H[4] * e.clientY + H[5]) / w;
      const h = s.hits.find(t => x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h);
      if (!h) return;
      flash[h.id] = Date.now() + 140;
      h.fn(); share(); save(); drawAll();
      setTimeout(drawAll, 160);
      // hold CLR to wipe the scratchpad
      if (/mfk\dCLR/.test(h.id)) { const cd = cdu[+h.id[3]]; const t = setTimeout(() => { cd.scratch = ''; drawAll(); }, 700); window.addEventListener('pointerup', () => clearTimeout(t), { once: true }); }
    });
    document.body.appendChild(el);
    for (let i = 0; i < 4; i++) {
      const dot = document.createElement('div');
      dot.textContent = i + 1;
      dot.style.cssText = 'position:fixed;width:20px;height:20px;margin:-10px;border-radius:50%;background:#4dff6a;color:#000;font:bold 12px/20px Arial;text-align:center;z-index:999990;display:none;cursor:move;touch-action:none';
      dot.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); drag = { s, i }; });
      document.body.appendChild(dot);
      s.dots.push(dot);
    }
    return s;
  });

  function place(s) {
    const vis = cfg.shown && is787() && (aligning || (inCockpit() && !s.behind));
    s.el.style.display = vis ? 'block' : 'none';
    s.dots.forEach(x => { x.style.display = vis && aligning ? 'block' : 'none'; });
    if (!vis) return;
    const p = px(s), H = homography(src(s.d), p);
    if (H) s.el.style.transform = 'matrix3d(' + [H[0], H[3], 0, H[6], H[1], H[4], 0, H[7], 0, 0, 1, 0, H[2], H[5], 0, 1].join(',') + ')';
    s.el.style.opacity = aligning ? 0.65 : 1;
    s.dots.forEach((x, i) => { x.style.left = p[i][0] + 'px'; x.style.top = p[i][1] + 'px'; });
  }
  function draw(s) {
    const g = s.g;
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, s.d.w, s.d.h);
    s.hits = [];
    if (s.id === 'mfd') { drawCDU(g, 0, 0, s.hits); drawCDU(g, 1, 420, s.hits); if (cdu.some(c => c.show !== 'ND')) box(g, 418, 0, 4, 548, '#101214'); }
    else drawMFK(g, s.id === 'mfkL' ? 0 : 1, s.hits, aligning);
  }
  const drawAll = () => surfaces.forEach(s => { try { draw(s); } catch (e) { console.error('[787 CDU]', e); } });

  const scene = () => { try { return geofs.api.viewer.scene; } catch (e) { return null; } };
  const modelMatrix = () => { try { const m = inst().object3d.model; return (m._model && m._model.modelMatrix) || m.modelMatrix; } catch (e) { return null; } };

  // remember the corners as points on the aircraft
  function anchor(s) {
    const sc = scene(), mm = modelMatrix();
    s.a = s.eye = null;
    if (!sc || !mm || typeof Cesium === 'undefined') return false;
    const C = Cesium.Cartesian3, inv = Cesium.Matrix4.inverse(mm, new Cesium.Matrix4());
    const off = sc.canvas.getBoundingClientRect(), pts = px(s).map(p => new Cesium.Cartesian2(p[0] - off.left, p[1] - off.top));
    const depth = [];
    const world = pts.map(p => {
      let w = null;
      try { if (sc.pickPositionSupported) w = sc.pickPosition(p); } catch (e) {}
      if (!w || !(C.distance(w, sc.camera.positionWC) < 5)) return null;
      depth.push(C.distance(w, sc.camera.positionWC));
      return w;
    });
    const avg = depth.length ? depth.reduce((a, b) => a + b, 0) / depth.length : 0.9;
    s.a = world.map((w, i) => {
      if (!w) { const r = sc.camera.getPickRay(pts[i]); w = C.add(r.origin, C.multiplyByScalar(r.direction, avg, new C()), new C()); }
      const l = Cesium.Matrix4.multiplyByPoint(inv, w, new C());
      return [l.x, l.y, l.z];
    });
    const eye = Cesium.Matrix4.multiplyByPoint(inv, sc.camera.positionWC, new C());
    s.eye = [eye.x, eye.y, eye.z];
    return true;
  }
  // Project the saved cockpit-space corners through the same aircraft model transform
  // used by the glass-cockpit model-part displays. This includes the full model transform
  // (translation, rotation and scale) and lets Cesium perform the camera projection.
  function track() {
    const sc = scene(), mm = modelMatrix(), C = window.Cesium && Cesium.Cartesian3;
    if (aligning || !sc || !mm || !C || !Cesium.SceneTransforms) return;
    const canvas = sc.canvas, off = canvas.getBoundingClientRect();
    const sx = off.width / Math.max(1, canvas.clientWidth || off.width);
    const sy = off.height / Math.max(1, canvas.clientHeight || off.height);
    surfaces.forEach(s => {
      if (!s.a || s.a.length !== 4) return;
      const out = [];
      for (const a of s.a) {
        const local = new C(a[0], a[1], a[2]);
        const world = Cesium.Matrix4.multiplyByPoint(mm, local, new C());
        const win = Cesium.SceneTransforms.worldToWindowCoordinates(sc, world, new Cesium.Cartesian2());
        if (!win || !isFinite(win.x) || !isFinite(win.y)) break;
        out.push([(off.left + win.x * sx) / window.innerWidth, (off.top + win.y * sy) / window.innerHeight]);
      }
      // Do not unlock/hide a locked panel because one frame briefly fails projection.
      // Keep its last valid aircraft-relative position until all four corners project again.
      if (out.length === 4) {
        s.behind = false;
        s.cur = out;
      }
      place(s);
    });
  }

  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const s = drag.s, W = window.innerWidth, H = window.innerHeight;
    if (drag.all) s.c = drag.c.map(p => [p[0] + (e.clientX - drag.x) / W, p[1] + (e.clientY - drag.y) / H]);
    else s.c[drag.i] = [e.clientX / W, e.clientY / H];
    s.cur = s.c; place(s);
  });
  window.addEventListener('pointerup', () => { drag = null; });

  /* ================= setup bar (not part of the aircraft UI) ================= */
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:8px;bottom:44px;z-index:999995;display:flex;gap:4px;font:12px Arial';
  document.body.appendChild(bar);
  let open = false;
  function buildBar(note) {
    bar.textContent = '';
    const add = (label, fn) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'background:#1b252d;color:#fff;border:1px solid #77808c;border-radius:4px;padding:5px 9px;cursor:pointer';
      b.onclick = () => { b.blur(); fn(); };
      bar.appendChild(b);
    };
    add('787 CDU', () => { open = !open; buildBar(); });
    if (open) {
      add(aligning ? 'Lock' : 'Align', () => {
        let msg = '';
        if (aligning) {
          const ok = surfaces.map(anchor).every(Boolean);
          surfaces.forEach(s => { cfg.surf[s.id] = { c: s.c, a: s.a, eye: s.eye }; });
          aligning = false;
          msg = ok ? 'Locked to cockpit' : 'No 3D data, fixed on screen';
        } else {
          surfaces.forEach(s => { s.c = s.cur; s.a = null; s.behind = false; });
          aligning = true;
        }
        save(); drawAll(); surfaces.forEach(place); buildBar(msg);
      });
      add('Reset positions', () => { surfaces.forEach(s => { s.c = s.cur = defaultCorners(s.d); s.a = s.eye = null; s.behind = false; }); cfg.surf = {}; save(); surfaces.forEach(place); });
      add(cfg.drawKeys ? 'Keys: drawn' : 'Keys: invisible', () => { cfg.drawKeys = !cfg.drawKeys; save(); drawAll(); buildBar(); });
      add('Clear flight', () => { Object.assign(F, fresh(), { userFix: F.userFix }); delete F.activating; backup = null; execPending = flexArmed = false; cdu.forEach(c => Object.assign(c, { page: 'IDENT', sub: 0, scratch: '', msg: '' })); share(); save(); drawAll(); });
    }
    if (note) { const n = document.createElement('span'); n.textContent = note; n.style.cssText = 'color:#fff;background:#000a;padding:5px;border-radius:4px'; bar.appendChild(n); }
  }
  window.addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyF') { cfg.shown = !cfg.shown; save(); surfaces.forEach(place); } });
  window.addEventListener('resize', () => surfaces.forEach(place));

  /* ================= boot ================= */
  let hooked = false;
  setInterval(() => {
    const sc = scene();
    if (sc && !hooked) { sc.postRender.addEventListener(() => { try { track(); } catch (e) {} }); hooked = true; }
    bar.style.display = cfg.shown && is787() ? 'flex' : 'none';
    drawAll(); surfaces.forEach(place);
  }, 500);
  buildBar(); drawAll();
  window.g787cdu = { F, cdu, press, surfaces, redraw: drawAll, force(v) { cfg.force = !!v; save(); } };
  console.log('[787 CDU] ready');
})();


/* ================= 787 GLASS COCKPIT ================= */

// ==UserScript==
// @name         GeoFS 787 Glass Cockpit (ND + EICAS screens, altimeter, customization panel)
// @namespace    geofs-787-native-screens
// @version      5.3.0
// @description  787 centre screens as real glass-panel parts: every screen shows a Boeing-style ND (left) and EICAS (right). The model's PFD is replaced by a 787-style PFD (or just the altimeter is patched). Full customization panel: glow, dim, halo, fonts, line weight, ND range/options, fuel unit, exclusion zones, screen fit/placement.
// @match        https://www.geo-fs.com/geofs.php*
// @match        https://geo-fs.com/geofs.php*
// @match        https://*.geo-fs.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * HOW IT WORKS
 *  - Each new screen is an aircraft PART (flat quad on the cockpit model) whose texture is a canvas, so
 *    perspective, head movement and occlusion by the yoke come from the GPU, exactly like GeoFS's own screens.
 *  - The altimeter is painted into the model's own PFD canvas by wrapping its renderer.
 *  - The ND + EICAS pictures are drawn once per ~30 ms into an offscreen canvas and shared by all screens.
 *  - v5.2: ND restyled after the real 787 ND, EICAS laid out after the 787EFIS EICAS picture.
 *  - SIMULATED (GeoFS has no model): TPR, N3, EGT, N2, fuel flow, oil, vibration, duct pressure, cabin altitude/rate,
 *    tank split, APU, stab / rudder trim, RNP/ANP, fuel temperature.
 *
 *  Panel: top-left (collapse with the "-" button).  Ctrl+Alt+C hides/shows it.
 *  Keys: Shift+L glow on/off, Shift+X add exclusion zone, Shift+Z undo zone, Alt+[ / Alt+] ND range.
 */

(function () {
  'use strict';
  if (window.__g787native) return;
  window.__g787native = true;

  /* ================================================================== *
   * CONFIG / SETTINGS
   * ================================================================== */
  const CFG = {
    matcher: /787|dreamliner|b78[789]|b78x/i,
    pfdMatch: /pfd|primary/i,
    forceShow: false,
    storeKey: 'g787-native-v4',
    lookKey: 'g787-look-v4',
    zoneKey: 'g787-zones-v4',
    watchMs: 250,
    preferNativeTemplate: true,
    fallbackModelUrl: 'https://raw.githubusercontent.com/ArjanKw/GeoFS-BlueAngels/refs/heads/main/Scripts/addon/models/glassPanel.gltf',
    texSize: 1024,
    pfd: { horizonX: 0.48, horizonY: 0.41, pxPerDeg: 0.012 },
    altRect: { x: 0.655, y: 0.045, w: 0.385, h: 0.64 },
    backdrop: 'dark',
    altGuide: false
  };

  // t = position along the line from the left PFD part to the right PFD part; kx/kz = size relative to the PFD part.
  // v4: ~7 % smaller than v3 so the glass stays inside the bezel opening (adjust with the Size slider).
  const SLOT_DEFS = {
    eicas:   { label: 'Center-left screen',   content: 'combined', t: 0.32, dz: 0,     kx: 1.44, kz: 0.98, defaultOn: true },
    systems: { label: 'Center-right screen',  content: 'combined', t: 0.72, dz: 0,     kx: 1.37, kz: 0.98, defaultOn: true },
    lower:   { label: 'Lower center (manual)', content: 'combined', t: 0.61, dz: -0.22, kx: 1.40, kz: 0.98, defaultOn: false }
  };

  const RANGES = [10, 20, 40, 80, 160, 320, 640];
  const S = {
    range: 40, auto: false, ndMode: 'hdg', showArpt: true, showSta: true, showWpt: true,
    lineMul: 1.4, tw: 0.8, fuelUnit: 'kg', inset: 10, aspect: 1.45,
    glow: true, glowI: 1.5, glowColor: 'lime', halo: true, dim: 0.45, dimNight: true, dimNow: 0,
    legends: true, sens: 0.03, cut: 0.55, thick: 1.0,
    zr: 0.3, zd: 0.9, zshow: false, zmsg: '',
    force: false, fontName: '', boosted: false, haloOn: false, glowN: 0,
    navCount: 0, navPath: '', painted: 0, pfdMode: 'replace', pfdAspect: 1.0,
    pfdW: 1.38, pfdH: 1.0, pfdDX: 0, pfdDZ: 0, pfdRange: 0, pfdRoute: true, pfdWpt: true, fdShow: true,
    pitchSign: 'auto', rollSign: 'auto', pLearn: 0, rLearn: 0,
    ndPage: 'map', transAlt: 18000,
    flightNo: '', squawk: '', selcal: '', registration: '', departure: '', etaZulu: '', v1: '', vr: '', v2: ''
  };
  const PERSIST = ['range', 'auto', 'ndMode', 'showArpt', 'showSta', 'showWpt', 'lineMul', 'tw', 'fuelUnit', 'inset', 'aspect',
                   'glow', 'glowI', 'glowColor', 'halo', 'dim', 'dimNight', 'legends', 'sens', 'cut', 'thick', 'zr', 'zd', 'pfdMode', 'pfdAspect',
                   'pfdW', 'pfdH', 'pfdDX', 'pfdDZ', 'pfdRange', 'pfdRoute', 'pfdWpt', 'fdShow', 'pitchSign', 'rollSign', 'pLearn', 'rLearn',
                   'ndPage', 'transAlt', 'flightNo', 'squawk', 'selcal', 'registration', 'departure', 'etaZulu', 'v1', 'vr', 'v2'];
  try {
    const sv = JSON.parse(localStorage.getItem(CFG.lookKey) || '{}') || {};
    PERSIST.forEach(k => { if (k in sv && typeof sv[k] === typeof S[k]) S[k] = sv[k]; });
  } catch (e) {}
  const saveS = () => { try { const o = {}; PERSIST.forEach(k => { o[k] = S[k]; }); localStorage.setItem(CFG.lookKey, JSON.stringify(o)); } catch (e) {} };

  /* ================================================================== *
   * HELPERS / SAFE GEOFS ACCESS
   * ================================================================== */
  const D2R = Math.PI / 180;
  const num = (n, d = 0) => (typeof n === 'number' && isFinite(n) ? n : d);
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const r4 = v => Math.round(v * 10000) / 10000;
  const log = (...a) => console.log('[G787]', ...a);
  const AC = () => (window.geofs && geofs.aircraft && geofs.aircraft.instance) || null;
  const V = () => (window.geofs && geofs.animation && geofs.animation.values) || {};
  const toRad = a => (window.V3 && V3.toRadians ? V3.toRadians(a.slice()) : a.map(v => v * D2R));
  const angDiff = (a, b) => ((a - b + 540) % 360) - 180;

  const COL = { green: '#00ff3c', white: '#ffffff', magenta: '#ff40ff', cyan: '#33e6ff',
                amber: '#ffb000', orange: '#ff8c1a', red: '#ff2a2a', bg: '#000608', grey: '#9aa3ad', dgrey: '#3a4250' };

  let is787Cache = { t: 0, v: false, ac: null };
  function aircraftIs787() {
    if (CFG.forceShow || S.force) return true;
    const now = Date.now(), ac = AC();
    if (ac === is787Cache.ac && now - is787Cache.t < 200) return is787Cache.v;
    let v = false;
    if (ac) {
      const s = [];
      try { s.push(ac.id, ac.definition && ac.definition.name, ac.definition && ac.definition.id); } catch (e) {}
      try { const r = ac.aircraftRecord || {}; s.push(r.name, r.id, r.fullPath, r.fullName); } catch (e) {}
      v = s.some(x => x != null && CFG.matcher.test(String(x)));
    }
    is787Cache = { t: now, v, ac };
    return v;
  }
  const inCockpit = () => { try { return geofs.camera.currentModeName === 'cockpit'; } catch (e) { return true; } };

  /* ================================================================== *
   * STATE (placement, per-screen content)
   * ================================================================== */
  let state = { v: 4, slots: {}, enabled: {}, content: {}, sizeMul: {}, manualPfd: [], flip: { adiPitch: 1, adiRoll: 1 }, altRect: null };
  try {
    const s = JSON.parse(localStorage.getItem(CFG.storeKey) || 'null');
    if (s && s.v === 4) state = Object.assign(state, s);
  } catch (e) {}
  if (state.altRect) Object.assign(CFG.altRect, state.altRect);
  Object.keys(SLOT_DEFS).forEach(id => { if (!(id in state.enabled)) state.enabled[id] = SLOT_DEFS[id].defaultOn; });
  const save = () => { try { localStorage.setItem(CFG.storeKey, JSON.stringify(state)); } catch (e) {} };

  /* ================================================================== *
   * FONT  (Futura Condensed Medium if installed, else Jost squeezed)
   * ================================================================== */
  const REAL_FONTS = ['Futura Condensed Medium', 'Futura-CondensedMedium', 'Futura Medium Condensed', 'Futura PT Cond Medium', 'Futura PT Condensed', 'Futura Condensed'];
  const JOST = '"Jost","Century Gothic","Avenir Next","Trebuchet MS",sans-serif';
  let FONT = JOST, CONDENSE = 0.82, REALFONT = false;
  let customFont = ''; try { customFont = localStorage.getItem('g787-font') || ''; } catch (e) {}
  function fontInstalled(name) {
    try {
      const c = document.createElement('canvas').getContext('2d'), t = 'mmmmmmmmmmlli1WQ@0123';
      const w = f => { c.font = f; return c.measureText(t).width; };
      return w('40px monospace') !== w('40px "' + name + '", monospace') || w('40px serif') !== w('40px "' + name + '", serif');
    } catch (e) { return false; }
  }
  function pickFont() {
    const hit = (customFont ? [customFont] : []).concat(REAL_FONTS).find(fontInstalled);
    if (hit) { FONT = '"' + hit + '",sans-serif'; CONDENSE = 1; REALFONT = true; S.fontName = hit; }
    else { FONT = JOST; CONDENSE = 0.82; REALFONT = false; S.fontName = 'Jost (fallback)'; }
  }
  function loadFont() {
    try {
      if (document.getElementById('g787-font') || !document.head) return;
      const l = document.createElement('link');
      l.id = 'g787-font'; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Jost:wght@400;500;600&display=swap';
      document.head.appendChild(l);
      if (document.fonts && document.fonts.load) { document.fonts.load('500 20px Jost'); document.fonts.load('600 20px Jost'); }
    } catch (e) {}
  }
  function T(g, s, x, y, size, color, align, weight) {
    g.save();
    g.font = (REALFONT ? 400 : (weight || 500)) + ' ' + size + 'px ' + FONT;
    g.fillStyle = color || COL.white; g.textAlign = align || 'left'; g.textBaseline = 'alphabetic';
    g.translate(x, y); g.scale(CONDENSE, 1);
    g.fillText(String(s), 0, 0);
    if (S.tw > 0) {
      g.strokeStyle = g.fillStyle; g.lineJoin = 'round';
      g.lineWidth = S.tw / (g.__b7boost ? S.lineMul : 1);
      g.strokeText(String(s), 0, 0);
    }
    g.restore();
  }
  // multiplies every ctx.lineWidth assignment so all lines get thicker without touching each draw call
  function boostLines(ctx) {
    if (ctx.__b7boost) return;
    try {
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx), 'lineWidth');
      Object.defineProperty(ctx, 'lineWidth', { get() { return d.get.call(this); }, set(v) { d.set.call(this, v * S.lineMul); }, configurable: true });
      ctx.__b7boost = true; S.boosted = true;
    } catch (e) {}
  }
  function rr(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
  }

  /* ================================================================== *
   * GEO MATHS + NAV DATA
   * ================================================================== */
  function distNm(a1, o1, a2, o2) {
    const dLat = (a2 - a1) * D2R, dLon = (o2 - o1) * D2R;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a1 * D2R) * Math.cos(a2 * D2R) * Math.sin(dLon / 2) ** 2;
    return 2 * 3440.065 * Math.asin(Math.sqrt(h));
  }
  function brg(a1, o1, a2, o2) {
    const dLon = (o2 - o1) * D2R, y = Math.sin(dLon) * Math.cos(a2 * D2R);
    const x = Math.cos(a1 * D2R) * Math.sin(a2 * D2R) - Math.sin(a1 * D2R) * Math.cos(a2 * D2R) * Math.cos(dLon);
    return (Math.atan2(y, x) / D2R + 360) % 360;
  }
  function ll(e) {
    if (!e || typeof e !== 'object') return null;
    let la = e.lat !== undefined ? e.lat : e.latitude, lo = e.lon !== undefined ? e.lon : (e.lng !== undefined ? e.lng : e.longitude);
    if (la === undefined) {
      const a = e.location || e.position || e.coordinates || e.coords || e.latlon;
      if (Array.isArray(a)) { la = a[0]; lo = a[1]; } else if (a && typeof a === 'object') { la = a.lat !== undefined ? a.lat : a.latitude; lo = a.lon !== undefined ? a.lon : (a.lng !== undefined ? a.lng : a.longitude); }
    }
    la = +la; lo = +lo;
    return isFinite(la) && isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && (la !== 0 || lo !== 0) ? [la, lo] : null;
  }
  function navNorm(e, key, p) {
    p = p || ll(e); if (!p) return null;
    const type = String(e.type || e.kind || e.navaidType || e.t || '').toUpperCase().replace(/[\s_]+/g, '-');
    const id = String(e.ident || e.icao || e.id || e.code || e.name || key || '').slice(0, 5).toUpperCase();
    return { lat: p[0], lon: p[1], type, id, name: String(e.name || ''), freq: e.freq || e.frequency };
  }
  const navSrcs = []; let navScanAt = 0;
  function isNavCollection(o, keys) {
    let ok = 0, tested = 0;
    for (let i = 0; i < keys.length && tested < 8; i++) {
      tested++; let e; try { e = o[keys[i]]; } catch (x) { continue; }
      const n = e && typeof e === 'object' && !Array.isArray(e) ? navNorm(e, keys[i]) : null;
      if (n && (n.type || n.id)) ok++;
    }
    return ok >= 5;
  }
  function scanNav() {
    const g = window.geofs; if (!g) return;
    navSrcs.length = 0; S.navPath = ''; S.navCount = 0;
    const direct = g.nav && g.nav.navaids;
    if (direct && typeof direct === 'object') {
      const n = Object.keys(direct).length;
      if (n) { navSrcs.push(direct); S.navCount = n; S.navPath = 'geofs.nav.navaids'; log('navaid source: geofs.nav.navaids (' + n + ' entries)'); return; }
    }
    const seen = new Set(), q = [], KEYRE = /nav|vor|ndb|dme|beacon|radio|ils|fix|station/i;
    const push = (o, p, d) => { try { if (o && typeof o === 'object' && !seen.has(o) && !(typeof Node !== 'undefined' && o instanceof Node)) { seen.add(o); q.push([o, p, d]); } } catch (e) {} };
    push(g.nav, 'geofs.nav', 0); push(g.navaids, 'geofs.navaids', 0);
    Object.keys(g).forEach(k => { if (KEYRE.test(k)) push(g[k], 'geofs.' + k, 0); });
    while (q.length && navSrcs.length < 40) {
      const [o, p, d] = q.shift(); let keys;
      try { keys = Object.keys(o); } catch (e) { continue; }
      if (keys.length >= 15 && isNavCollection(o, keys)) { navSrcs.push(o); S.navCount += keys.length; S.navPath += (S.navPath ? ' + ' : '') + p; continue; }
      if (d < 3) for (const k of keys.slice(0, 300)) { let v; try { v = o[k]; } catch (e) { continue; } if (v && typeof v === 'object') push(v, p + '.' + k, d + 1); }
    }
    if (navSrcs.length) log('navaid source:', S.navPath, '(' + S.navCount + ' entries)');
  }

  const NS = { lat: 0, lon: 0, hdg: 0, trk: 0, turn: 0, gs: 0, tas: 0, t: 0, prev: null, near: [], nearAt: 0, nearKey: '', rw: [], rwAt: 0,
               aps: [], apsAt: 0, leg: 0, planSig: '', wps: [], tuned: [null, null], cab: { alt: 0, t: 0, rate: 0, ldg: 0 } };
  NS.apHdg = () => { const ap = (window.geofs && geofs.autopilot && geofs.autopilot.values) || {}; return num(ap.heading, NS.hdg); };

  function refreshNear() {
    const now = performance.now();
    const key = Math.round(NS.lat * 20) + ',' + Math.round(NS.lon * 20) + ',' + S.range;
    if (now - NS.nearAt < 3000 && key === NS.nearKey) return;
    NS.nearAt = now; NS.nearKey = key;
    if (!navSrcs.length) { if (now - navScanAt > 5000) { navScanAt = now; scanNav(); } NS.near = []; return; }
    const rng = Math.max(S.range * 1.25, 60), dLat = rng / 60, dLon = dLat / Math.max(0.2, Math.cos(NS.lat * D2R)), out = [];
    navSrcs.forEach(c => { for (const k in c) {
      let e; try { e = c[k]; } catch (x) { continue; }
      const p = ll(e); if (!p || Math.abs(p[0] - NS.lat) > dLat || Math.abs(p[1] - NS.lon) > dLon) continue;
      const n = navNorm(e, k, p); n.d = distNm(NS.lat, NS.lon, n.lat, n.lon); out.push(n);
    } });
    out.sort((a, b) => a.d - b.d); NS.near = out.slice(0, 160);
  }
  function refreshRunways() {
    const now = performance.now(); if (now - NS.rwAt < 1000) return; NS.rwAt = now; NS.rw = [];
    const nr = geofs.runways && geofs.runways.nearRunways; if (!nr) return;
    Object.values(nr).forEach(rw => {
      const loc = rw && rw.location; if (!loc || !isFinite(loc[0]) || !isFinite(loc[1])) return;
      let end;
      if (rw.lengthInLla && isFinite(rw.lengthInLla[0])) end = [loc[0] + rw.lengthInLla[0], loc[1] + rw.lengthInLla[1]];
      else { const L = num(rw.length, 3000) / 1852 / 60, hd = num(rw.heading) * D2R; end = [loc[0] + L * Math.cos(hd), loc[1] + L * Math.sin(hd) / Math.cos(loc[0] * D2R)]; }
      NS.rw.push({ a: [loc[0], loc[1]], b: end, id: String(rw.name || rw.id || rw.ident || '') });
    });
  }
  function refreshAirports() {
    const now = performance.now(); if (now - NS.apsAt < 2500) return; NS.apsAt = now; NS.aps = [];
    const list = geofs.mainAirportList; if (!list) return;
    const rng = Math.min(S.range * 1.2, 200), dLat = rng / 60, dLon = dLat / Math.max(0.2, Math.cos(NS.lat * D2R)), out = [];
    for (const k in list) { const e = list[k]; if (!e || !isFinite(e[0]) || Math.abs(e[0] - NS.lat) > dLat || Math.abs(e[1] - NS.lon) > dLon) continue; out.push({ id: k.toUpperCase(), lat: e[0], lon: e[1], d: distNm(NS.lat, NS.lon, e[0], e[1]) }); }
    out.sort((a, b) => a.d - b.d); NS.aps = out.slice(0, 30);
  }
  function tunedNavaid(i) {
    try {
      const N = geofs.nav, U = N && (N.units || N.radios); const u = U && ((U.length >= 3 || !U[0]) ? U[i] : U[i - 1]);
      const nv = u && (u.navaid || u.station || u.selectedNavaid || u.currentNavaid || u.target || u);
      const n = nv && navNorm(nv, '', ll(nv)); if (n) return n;
    } catch (e) {}
    return null;
  }

  function updateNS() {
    const now = performance.now(); if (now - NS.t < 40) return;
    NS.t = now;
    const inst = geofs.aircraft.instance, lla = inst.llaLocation || [0, 0, 0], v = V();
    NS.lat = lla[0]; NS.lon = lla[1]; NS.hdg = num(v.heading360, num(v.heading));
    if (NS.prev && now - NS.prev.t > 200) {
      const d = distNm(NS.prev.lat, NS.prev.lon, NS.lat, NS.lon), s = (now - NS.prev.t) / 1000, gsI = d / s * 3600;
      if (gsI < 2500) {
        NS.gs = NS.gs ? NS.gs * 0.7 + gsI * 0.3 : gsI;
        if (gsI > 15) {
          const nt = brg(NS.prev.lat, NS.prev.lon, NS.lat, NS.lon), nTrk = (NS.trk + angDiff(nt, NS.trk) * 0.4 + 360) % 360;
          NS.turn = NS.turn * 0.8 + (angDiff(nTrk, NS.trk) / s) * 0.2; NS.trk = nTrk;
        }
      }
      NS.prev = { lat: NS.lat, lon: NS.lon, t: now };
    } else if (!NS.prev) { NS.prev = { lat: NS.lat, lon: NS.lon, t: now }; NS.trk = NS.hdg; }
    if (NS.gs < 15) { NS.trk = NS.hdg; NS.turn = 0; }
    NS.tas = num(v.ktas, num(v.kias) * 1.12);

    const alt = num(v.altitude), cab = Math.min(8000, Math.max(0, alt * 0.19));
    if (NS.cab.t) { const s = (now - NS.cab.t) / 1000; if (s > 0.5) { NS.cab.rate = NS.cab.rate * 0.8 + ((cab - NS.cab.alt) / s * 60) * 0.2; NS.cab.alt = cab; NS.cab.t = now; } }
    else { NS.cab.alt = cab; NS.cab.t = now; }
    if (inst.groundContact) NS.cab.ldg = Math.round(alt / 10) * 10;

    refreshNear(); refreshRunways(); if (S.showArpt) refreshAirports();

    const wps = ((geofs.flightPlan && geofs.flightPlan.waypointArray) || []).filter(w => w && isFinite(w.lat) && isFinite(w.lon));
    NS.wps = wps;
    const sig = wps.length + ':' + (wps[0] ? wps[0].lat : '');
    if (sig !== NS.planSig) { NS.planSig = sig; NS.leg = 0; let best = 1e9; wps.forEach((w, i) => { const d = distNm(NS.lat, NS.lon, w.lat, w.lon); if (d < best) { best = d; NS.leg = i; } }); }
    while (NS.leg < wps.length - 1 && distNm(NS.lat, NS.lon, wps[NS.leg].lat, wps[NS.leg].lon) < 1.5) NS.leg++;

    if (S.auto) {
      let m = 0; for (let i = NS.leg; i < wps.length; i++) m = Math.max(m, distNm(NS.lat, NS.lon, wps[i].lat, wps[i].lon));
      const r = wps.length ? (RANGES.find(x => x >= Math.max(10, m * 1.1)) || 640) : 40;
      if (r !== S.range) { S.range = r; NS.nearAt = 0; }
    }
    const vors = NS.near.filter(n => /VOR|TACAN/.test(n.type));
    NS.tuned = [tunedNavaid(1) || vors[0] || null, tunedNavaid(2) || vors[1] || null];
  }

  /* ================================================================== *
   * FUEL / FMC THRUST LIMIT / OVERHEAD MESSAGES (shared bus)
   * ================================================================== */
  let fuelAt = 0, fuelCache = null;
  function fuelData() {
    const now = performance.now(); if (now - fuelAt < 1000) return fuelCache; fuelAt = now;
    try {
      const f = JSON.parse(localStorage.getItem('gfl_fuel2') || 'null'), tg = JSON.parse(localStorage.getItem('gfl_target') || 'null');
      fuelCache = f && isFinite(f.left) && f.cap > 0 ? { left: f.left, cap: f.cap, cruise: num(f.cruise, 16000), speed: num(f.speed, 490), target: tg } : null;
    } catch (e) { fuelCache = null; }
    return fuelCache;
  }
  const kg1000 = lb => (S.fuelUnit === 'lb' ? lb / 1000 : lb * 0.45359237 / 1000).toFixed(1);

  // window.GFSBus.thrust() -> published by the FMC script; window.GFSBus.msgs -> filled by the overhead panel
  const FS = { derate: 0, assumed: null, limitPct: null, flexOn: false, seen: false };
  function scrapeFmc() {
    try {
      if (window.GFSBus && typeof window.GFSBus.thrust === 'function') return;
      const txt = (r, i) => { const c = r && r.children[i]; return c ? c.textContent.trim() : ''; };
      document.querySelectorAll('#geofs-fmc-container .fmcs, .fmc-ov .fmcs').forEach(scr => {
        const ttl = scr.querySelector('.ttl'), dts = scr.querySelectorAll('.dt');
        if (ttl && ttl.textContent.trim().indexOf('THRUST LIM') === 0 && dts.length >= 5) {
          for (let i = 0; i < 3; i++) { const c = dts[1 + i].children[0]; if (c && c.classList.contains('g')) FS.derate = i; }
          const a = parseInt(txt(dts[0], 2), 10); FS.assumed = isNaN(a) ? null : a;
          const pct = parseFloat(txt(dts[4], 0)); if (isFinite(pct)) FS.limitPct = pct;
          FS.flexOn = /FLEX ACTIVE/.test(txt(dts[4], 2)); FS.seen = true;
        } else {
          scr.querySelectorAll('.lb').forEach((lb, i) => {
            if (txt(lb, 0) !== 'THRUST') return;
            const k = ['TO', 'TO-1', 'TO-2'].indexOf(txt(dts[i], 0));
            if (k >= 0) { FS.derate = k; FS.seen = true; }
          });
        }
      });
    } catch (e) {}
  }
  setInterval(scrapeFmc, 500);

  function thrustSel(ground) {
    try {
      const b = window.GFSBus;
      let t = b && typeof b.thrust === 'function' ? b.thrust() : null;
      if (!t && FS.seen) {
        const f1 = Math.sqrt(24 / 26), f2 = Math.sqrt(22 / 26), flexOn = FS.flexOn && !!ground;
        t = { derate: FS.derate, assumed: FS.assumed, flexOn, f1, f2,
              limit: flexOn && FS.limitPct ? FS.limitPct / 100 : [1, f1, f2][FS.derate] || 1,
              flexLimit: FS.assumed !== null && FS.limitPct ? FS.limitPct / 100 : null };
      }
      if (!t) return null;
      return { derate: t.derate | 0, assumed: isFinite(t.assumed) && t.assumed !== null ? t.assumed : null, flexOn: !!t.flexOn, limit: clamp(num(t.limit, 1), 0.5, 1),
               f1: clamp(num(t.f1, Math.sqrt(24 / 26)), 0.5, 1), f2: clamp(num(t.f2, Math.sqrt(22 / 26)), 0.5, 1),
               flexLimit: t.flexLimit == null ? null : clamp(num(t.flexLimit, 1), 0.5, 1) };
    } catch (e) { return null; }
  }
  function busAnnounce(text) {
    const bus = (window.GFSBus = window.GFSBus || {}), m = (bus.msgs = bus.msgs || []);
    const t = String(text).replace(/\s*→\s*/g, ' ').replace('…', '...').trim(), last = m[m.length - 1];
    if (!t || (last && last.text === t && Date.now() - last.t < 1500)) return;
    m.push({ t: Date.now(), text: t }); if (m.length > 20) m.shift();
  }
  try {
    new MutationObserver(muts => muts.forEach(mu => mu.addedNodes.forEach(n => {
      if (n.nodeType === 1 && n.classList && n.classList.contains('oh-popup')) busAnnounce(n.textContent);
    }))).observe(document.body, { childList: true });
  } catch (e) {}
  function recentAnnounces() {
    try {
      const m = (window.GFSBus && window.GFSBus.msgs) || [], now = Date.now(), seen = {}, out = [];
      for (let i = m.length - 1; i >= 0; i--) {
        const a = m[i], txt = String(a.text).slice(0, 26);
        if (now - a.t < 8000 && !seen[txt]) { seen[txt] = 1; out.unshift(txt); }
      }
      return out;
    } catch (e) { return []; }
  }

  /* ================================================================== *
   * ENGINES / GEAR / FLAPS
   * ================================================================== */
  function engines() {
    const inst = geofs.aircraft.instance, v = V();
    const thrL = num(v.smoothThrottleLeft, num(v.smoothThrottle, num(v.throttle)));
    const thrR = num(v.smoothThrottleRight, num(v.smoothThrottle, num(v.throttle)));
    const on = !!v.enginesOn;
    return [0, 1].map(i => {
      const e = (inst.engines || [])[i]; let n1 = NaN;
      if (e && typeof e.rpm === 'number') { const max = num(e.maxRPM, num(e.definition && e.definition.maxRPM, 0)); n1 = max > 0 ? 100 * e.rpm / max : e.rpm; }
      if (!isFinite(n1) || n1 > 130) n1 = on ? 22 + 78 * (i ? thrR : thrL) : 0;
      n1 = clamp(n1, 0, 110); const run = n1 > 2;
      return { n1, n2: run ? 55 + 0.45 * n1 : 0, egt: run ? 380 + n1 / 100 * 520 : 25, ff: run ? (0.35 + n1 / 100 * 2.6) : 0, run,
               oilP: run ? 70 + n1 * 0.2 : 0, oilT: run ? 55 + n1 * 0.55 : 20, vib: run ? 0.1 + n1 * 0.003 : 0 };
    });
  }
  function gearFlaps() {
    const v = V(), inst = geofs.aircraft.instance, ctl = window.controls || {};
    const gear = clamp(num(ctl.gear && ctl.gear.position, num(v.gearPosition, 0)), 0, 1);   // 0 = down, 1 = up
    const fl = ctl.flaps || {}, max = num(fl.maxPosition, num(inst.definition && inst.definition.flapsSteps, 0)) || 1;
    return { gear, flap: clamp(num(v.flapsPosition, num(fl.position, 0)) / max, 0, 1), flapTgt: clamp(num(v.flapsTarget, num(fl.target, num(fl.position, 0))) / max, 0, 1) };
  }

  /* ================================================================== *
   * ND (navigation display)  -- drawn in a virtual pane W x PH (W = 512)
   * ================================================================== */
  function hexagon(g, x, y, s) { g.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * s, y + Math.sin(a) * s); } g.closePath(); g.stroke(); }
  function headingBug(g, r) {
    g.save(); g.strokeStyle = COL.magenta; g.lineWidth = 3; g.lineJoin = 'miter';
    g.beginPath(); g.moveTo(-15, -r - 2); g.lineTo(-15, -r - 17); g.lineTo(-6, -r - 17); g.lineTo(-6, -r - 9); g.lineTo(6, -r - 9); g.lineTo(6, -r - 17); g.lineTo(15, -r - 17); g.lineTo(15, -r - 2); g.stroke();
    g.restore();
  }
  function vorPointer(g, cx, cy, rel, len, dbl) {
    g.save(); g.translate(cx, cy); g.rotate(rel * D2R); g.strokeStyle = COL.green; g.lineWidth = 3;
    (dbl ? [-3, 3] : [0]).forEach(o => {
      g.beginPath(); g.moveTo(o, -len * 0.3); g.lineTo(o, -len); g.stroke();
      g.beginPath(); g.moveTo(o, len * 0.32); g.lineTo(o, len * 0.6); g.stroke();
    });
    g.beginPath(); g.moveTo(0, -len - 14); g.lineTo(-8, -len + 2); g.lineTo(8, -len + 2); g.closePath(); g.stroke();
    g.restore();
  }

  /* ---------------------------------------------------------------- ND --- */
  function navSymbol(g, n, x, y) {
    g.strokeStyle = COL.green; g.fillStyle = COL.green; g.lineWidth = 2;
    const t = n.type;
    if (/NDB/.test(t)) { g.setLineDash([2, 3]); g.beginPath(); g.arc(x, y, 6, 0, 7); g.stroke(); g.setLineDash([]); g.beginPath(); g.arc(x, y, 1.6, 0, 7); g.fill(); }
    else if (/VORTAC|TACAN/.test(t)) { hexagon(g, x, y, 7); g.beginPath(); for (let i = 0; i < 3; i++) { const a = i * 2 * Math.PI / 3 - Math.PI / 2; g.moveTo(x + Math.cos(a) * 7, y + Math.sin(a) * 7); g.lineTo(x + Math.cos(a) * 12, y + Math.sin(a) * 12); } g.stroke(); }
    else if (/VOR-DME|VORDME|DME-VOR/.test(t)) { hexagon(g, x, y, 6); g.strokeRect(x - 8, y - 8, 16, 16); }
    else if (/VOR/.test(t)) { hexagon(g, x, y, 7); g.beginPath(); g.arc(x, y, 1.6, 0, 7); g.fill(); }
    else if (/DME/.test(t)) { g.strokeRect(x - 5, y - 5, 10, 10); }
    else { g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 5, y); g.lineTo(x, y + 6); g.lineTo(x - 5, y); g.closePath(); g.stroke(); }
  }

  // four-pointed waypoint star
  function ndStar(g, x, y, s, col) {
    const q = s * 0.22;
    g.beginPath();
    g.moveTo(x, y - s); g.lineTo(x + q, y - q); g.lineTo(x + s, y); g.lineTo(x + q, y + q);
    g.lineTo(x, y + s); g.lineTo(x - q, y + q); g.lineTo(x - s, y); g.lineTo(x - q, y - q); g.closePath();
    g.fillStyle = '#000'; g.fill(); g.strokeStyle = col; g.lineWidth = 1.6; g.stroke();
  }
  function ndConstraint(a) {
    a = num(a, 0); if (a <= 0) return '';
    return a >= 18000 ? 'FL' + String(Math.round(a / 100)).padStart(3, '0') : String(Math.round(a));
  }

  /* ---------------- vertical situation display helpers ---------------- */
  const TER = { at: 0, n: 64, h: [], range: 0 };
  function terrainFt(lat, lon) {
    try {
      const h = geofs.api.viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
      return isFinite(h) ? h * 3.28084 : null;
    } catch (e) { return null; }
  }
  function routePath() {
    const p = [{ lat: NS.lat, lon: NS.lon }];
    for (let i = NS.leg; i < NS.wps.length; i++) p.push(NS.wps[i]);
    return p;
  }
  // point at distance d (NM) along the route; beyond the last waypoint it continues on the last leg / current track
  function pathPoint(path, d) {
    let rem = d;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], L = distNm(a.lat, a.lon, b.lat, b.lon);
      if (rem <= L) { const f = L ? rem / L : 0; return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f }; }
      rem -= L;
    }
    const last = path[path.length - 1], prev = path.length > 1 ? path[path.length - 2] : null;
    const b = prev ? brg(prev.lat, prev.lon, last.lat, last.lon) * D2R : NS.trk * D2R, lat = last.lat + rem / 60 * Math.cos(b);
    return { lat, lon: last.lon + rem / 60 * Math.sin(b) / Math.max(0.2, Math.cos(lat * D2R)) };
  }
  function sampleTerrain(range, gndNow) {
    const now = performance.now();
    if (now - TER.at < 1500 && TER.range === range && TER.h.length) return TER.h;
    TER.at = now; TER.range = range;
    const path = routePath(), out = []; let prev = gndNow;
    for (let i = 0; i <= TER.n; i++) {
      const p = pathPoint(path, range * i / TER.n), h = terrainFt(p.lat, p.lon);
      if (h !== null) prev = Math.max(0, h);
      out.push(prev);
    }
    TER.h = out; return out;
  }

  // vertical situation display: planned profile (magenta), predicted path (white), terrain, waypoints,
  // FAF, T/C, T/D, transition altitude, selected altitude
  function drawVert(g, W, y0, h) {
    const v = V(), alt = num(v.altitude), vs = num(v.verticalSpeed !== undefined ? v.verticalSpeed : v.climbrate);
    const gndNow = isFinite(v.haglFeet) ? Math.max(0, alt - v.haglFeet) : 0;
    const ap = (window.geofs && geofs.autopilot) || {}, selAlt = ap.on && ap.values ? num(ap.values.altitude, NaN) : NaN;
    const range = S.range, wps = NS.wps, gsx = NS.gs > 30 ? NS.gs : 250;
    const ax = 38, x1 = W - 8, pw = x1 - ax;
    const topZ = clamp(Math.round(h * 0.22), 36, 50), plotTop = y0 + topZ, plotBot = y0 + h - 16;

    // route distances
    const cum = []; let c = 0, px = NS.lat, py = NS.lon;
    for (let i = NS.leg; i < wps.length; i++) { c += distNm(px, py, wps[i].lat, wps[i].lon); px = wps[i].lat; py = wps[i].lon; cum.push({ w: wps[i], d: c }); }
    const total = cum.length ? c : 0, terr = sampleTerrain(range, gndNow);
    const cons = cum.filter(e => num(e.w.alt, 0) > 0);
    let destG = 0;
    if (cum.length) { const lw = cum[cum.length - 1].w, t = terrainFt(lw.lat, lw.lon); destG = t !== null ? Math.max(0, t) : terr[terr.length - 1]; }

    // T/C, T/D, FAF
    let cruise = Math.max(alt, isFinite(selAlt) ? selAlt : 0); cons.forEach(e => { cruise = Math.max(cruise, e.w.alt); });
    let tocD = null, todD = null, fafD = null;
    if (vs > 300 && cruise - alt > 500) tocD = (cruise - alt) / vs * gsx / 60; else cruise = alt;
    if (cum.length && tocD !== null && tocD > total) tocD = null;
    if (cum.length && vs > -300 && cruise - destG > 4000) {
      const d = total - (cruise - destG - 1500) / 318;         // 3 degree descent to 1500 ft AGL
      if (d > 0.5 && (tocD === null || d > tocD)) todD = d;
    }
    if (cum.length) {
      const named = cum.find(e => /FAF|^IF\d*$/i.test(String(e.w.ident || e.w.id || e.w.name || '')));
      if (named) fafD = named.d;
      else {
        let best = null; cum.forEach(e => { const k = total - e.d; if (k >= 3 && k <= 12 && (best === null || Math.abs(k - 6) < Math.abs(total - best - 6))) best = e.d; });
        fafD = best !== null ? best : (total > 6 ? total - 5 : null);
      }
    }

    // planned profile (knots)
    const knots = [{ d: 0, a: alt }];
    if (cons.length) cons.forEach(e => { if (e.d > knots[knots.length - 1].d) knots.push({ d: e.d, a: e.w.alt }); });
    else if (cum.length) {
      if (tocD !== null) knots.push({ d: tocD, a: cruise });
      if (todD !== null) { knots.push({ d: todD, a: cruise }); knots.push({ d: total, a: destG }); }
      else knots.push({ d: total, a: cruise });
    }
    const altAt = d => {
      for (let i = 1; i < knots.length; i++) if (d <= knots[i].d) { const a = knots[i - 1], b = knots[i], f = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0; return a.a + (b.a - a.a) * f; }
      return knots[knots.length - 1].a;
    };

    // altitude scale
    let lowA = Math.min(alt, Math.min.apply(null, terr)), highA = Math.max(alt, Math.max.apply(null, terr));
    knots.forEach(k => { if (k.d <= range * 1.05) { lowA = Math.min(lowA, k.a); highA = Math.max(highA, k.a); } });
    if (isFinite(selAlt)) highA = Math.max(highA, selAlt);
    const lo = Math.max(0, Math.floor((lowA - 1500) / 2000) * 2000);
    let hi = Math.ceil((highA + 1500) / 2000) * 2000; if (hi - lo < 6000) hi = lo + 6000;
    const yA = a => plotBot - clamp((a - lo) / (hi - lo), -0.05, 1.05) * (plotBot - plotTop), xD = d => ax + clamp(d / range, 0, 1) * pw;
    const step = hi - lo <= 12000 ? 2000 : hi - lo <= 24000 ? 4000 : 10000;

    g.save(); g.beginPath(); g.rect(0, y0, W, h); g.clip();
    g.fillStyle = '#000'; g.fillRect(0, y0, W, h);
    seg(g, 0, y0 + 1, W, y0 + 1, '#e0e5ea', 1.8);

    // altitude axis + grid
    for (let a = Math.ceil(lo / step) * step; a <= hi; a += step) {
      g.setLineDash([2, 6]); seg(g, ax, yA(a), x1, yA(a), '#2b3640', 1); g.setLineDash([]);
      T(g, String(a), ax - 4, yA(a) + 4, 11, COL.cyan, 'right');
    }
    seg(g, ax, plotTop, ax, plotBot, COL.grey, 1.2);
    // distance axis
    for (let k = 0; k <= 4; k++) {
      const d = range * k / 4, x = xD(d);
      seg(g, x, plotBot, x, plotBot + 4, COL.green, 1.2); T(g, String(Math.round(d)), x, y0 + h - 3, 11, COL.green, 'center');
    }

    // terrain
    g.beginPath(); g.moveTo(ax, plotBot);
    terr.forEach((t, i) => g.lineTo(ax + pw * i / (terr.length - 1), yA(t)));
    g.lineTo(x1, plotBot); g.closePath(); g.fillStyle = '#2faa3c'; g.fill();
    g.beginPath(); terr.forEach((t, i) => { const x = ax + pw * i / (terr.length - 1); i ? g.lineTo(x, yA(t)) : g.moveTo(x, yA(t)); });
    g.strokeStyle = '#8af09a'; g.lineWidth = 1.5; g.stroke();

    // transition altitude
    const ta = S.transAlt;
    if (ta > lo && ta < hi) { g.setLineDash([8, 5]); seg(g, ax, yA(ta), x1, yA(ta), COL.amber, 1.4); g.setLineDash([]); T(g, 'TRANS ALT ' + ta, x1 - 2, yA(ta) - 3, 10, COL.amber, 'right'); }
    // selected altitude
    if (isFinite(selAlt)) {
      g.setLineDash([9, 6]); seg(g, ax, yA(selAlt), x1, yA(selAlt), COL.magenta, 1.4); g.setLineDash([]);
      T(g, String(Math.round(selAlt)), 3, y0 + 15, 13, COL.cyan, 'left', 600);
    }

    // waypoint drop lines + labels (FAF first so it keeps its place)
    const labs = [];
    if (fafD !== null && fafD <= range) labs.push({ d: fafD, a: 'FAF', b: '', col: COL.cyan, pri: 1 });
    cum.forEach(e => { if (e.d <= range) { const cst = ndConstraint(e.w.alt); labs.push({ d: e.d, a: wpName(e.w), b: cst || '', col: COL.white, pri: 0, dim: !cst ? ndConstraint(Math.round(altAt(e.d) / 100) * 100) : '' }); } });
    const drawn = [];
    labs.sort((p, q) => q.pri - p.pri || p.d - q.d).forEach(L => {
      const x = xD(L.d); if (drawn.some(dx => Math.abs(dx - x) < 40)) return;
      drawn.push(x);
      g.setLineDash([3, 6]); seg(g, x, y0 + topZ - 6, x, plotBot, L.col === COL.cyan ? COL.cyan : COL.white, 1.1); g.setLineDash([]);
      T(g, L.a, x, y0 + 15, 12, L.col, 'center', 600);
      if (L.b) T(g, L.b, x, y0 + 29, 11, COL.white, 'center'); else if (L.dim) T(g, L.dim, x, y0 + 29, 11, COL.grey, 'center');
    });

    // planned path (magenta) + waypoint marks
    if (knots.length > 1) {
      g.strokeStyle = COL.magenta; g.lineWidth = 2.4; g.beginPath(); g.moveTo(xD(0), yA(alt));
      knots.forEach((k, i) => { if (i && k.d <= range) g.lineTo(xD(k.d), yA(k.a)); });
      if (knots[knots.length - 1].d > range) g.lineTo(xD(range), yA(altAt(range)));
      g.stroke();
      cum.forEach(e => { if (e.d <= range) { g.beginPath(); g.arc(xD(e.d), yA(altAt(e.d)), 3.2, 0, 7); g.fillStyle = '#000'; g.fill(); g.strokeStyle = COL.white; g.lineWidth = 1.5; g.stroke(); } });
    }
    // T/C and T/D
    [[tocD, 'T/C', cruise], [todD, 'T/D', cruise]].forEach(([d, l, a]) => {
      if (d === null || d > range) return;
      const x = xD(d), y = yA(a);
      g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fillStyle = COL.green; g.fill();
      T(g, l, x + 6, y - 6, 12, COL.green, 'left', 600);
    });

    // predicted (actual) path, white: current vertical speed until the selected altitude is captured
    const vsNmin = gsx / 60;
    g.strokeStyle = COL.white; g.lineWidth = 2; g.beginPath(); g.moveTo(xD(0), yA(alt));
    for (let i = 1; i <= 48; i++) {
      const d = range * i / 48; let a = alt + vs * (d / vsNmin);
      if (isFinite(selAlt) && (selAlt - alt) * vs > 0) a = vs > 0 ? Math.min(a, selAlt) : Math.max(a, selAlt);
      g.lineTo(xD(d), yA(a));
    }
    g.stroke();

    // own-ship + altitude readout
    const oy = yA(alt);
    poly(g, [[ax - 9, oy - 6], [ax + 3, oy], [ax - 9, oy + 6]], '#000', COL.white, 1.8);
    T(g, String(Math.round(alt / 10) * 10), ax + 8, oy - 6, 12, COL.white, 'left', 600);
    g.restore();
  }

  /* ---------------- ND ---------------- */
  function ndTabs(g, W, page) {
    const w = 84, h = 22, y = 3, x = W / 2 - w;
    [['MAP', x, 'map'], ['PLAN', x + w, 'plan']].forEach(([l, tx, id]) => {
      const sel = page === id;
      box(g, tx, y, w, h, sel ? '#1fae4a' : '#3b3f44', sel ? COL.magenta : '#6d747b', sel ? 2.5 : 1.5);
      T(g, l, tx + w / 2, y + 17, 16, sel ? '#000' : '#cfd6dc', 'center', 600);
    });
  }

  function drawND(g, W, PH) {
    updateNS();
    const plan = S.ndPage === 'plan';
    const VH = Math.round(PH * 0.33), sepY = PH - VH, cx = W / 2, cy = sepY - 76;
    const r = Math.max(120, Math.min(430, cy - 100)), range = S.range;
    const ref = S.ndMode === 'trk' ? NS.trk : NS.hdg, v = V();
    const alt = num(v.altitude), vs = num(v.verticalSpeed !== undefined ? v.verticalSpeed : v.climbrate);
    const wps = NS.wps, tgt = plan ? wps[NS.leg] : null;
    const R = plan ? Math.max(100, Math.min(W / 2 - 10, (sepY - 48) / 2)) : r;
    const mcy = plan ? 38 + (sepY - 38) / 2 : cy, pp = R / range;
    const cLat = tgt ? tgt.lat : NS.lat, cLon = tgt ? tgt.lon : NS.lon, hr = plan ? 0 : ref * D2R, cref = plan ? 0 : ref;
    const trkRel = angDiff(NS.trk, cref);
    const P = (lat, lon) => {
      const dN = (lat - cLat) * 60, dE = (lon - cLon) * 60 * Math.cos(cLat * D2R);
      return [cx + (dE * Math.cos(hr) - dN * Math.sin(hr)) * pp, mcy - (dE * Math.sin(hr) + dN * Math.cos(hr)) * pp];
    };
    const own = P(NS.lat, NS.lon);

    // ---- range rings
    g.save(); g.beginPath(); g.rect(0, plan ? 30 : 0, W, sepY - (plan ? 30 : 0)); g.clip();
    g.strokeStyle = '#d5dbe0'; g.lineWidth = 1.5;
    if (plan) { g.beginPath(); g.arc(cx, mcy, R * 0.5, 0, Math.PI * 2); g.stroke(); }
    else [0.25, 0.5, 0.75].forEach(f => { g.beginPath(); g.arc(cx, cy, r * f, Math.PI - 0.17, Math.PI * 2 + 0.17); g.stroke(); });
    g.restore();
    T(g, String(range / 2), cx - 12, mcy - R * 0.5 - 6, 20, COL.white, 'right');

    // ---- map layer
    g.save(); g.beginPath(); g.rect(0, plan ? 30 : 84, W, sepY - (plan ? 30 : 84)); g.clip(); g.beginPath(); g.arc(cx, mcy, R, 0, Math.PI * 2); g.clip();
    g.strokeStyle = COL.white; g.lineWidth = 3;
    NS.rw.forEach(rw => {
      let a = P(rw.a[0], rw.a[1]), b = P(rw.b[0], rw.b[1]);
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 8) { const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, ux = L ? (b[0] - a[0]) / L : 0, uy = L ? (b[1] - a[1]) / L : -1; a = [mx - ux * 4, my - uy * 4]; b = [mx + ux * 4, my + uy * 4]; }
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      if (range <= 40 && rw.id) T(g, rw.id, a[0] + 6, a[1] - 4, 13, COL.white);
    });
    if (S.showArpt) {
      g.lineWidth = 2;
      NS.aps.forEach((a, i) => {
        if (a.d > range * 1.05) return; const p = P(a.lat, a.lon);
        g.strokeStyle = COL.white; g.beginPath(); g.arc(p[0], p[1], 7, 0, 7); g.stroke();
        if (i < 14) T(g, a.id, p[0] + 10, p[1] + 5, 14, COL.white);
      });
    }
    if (S.showSta) {
      NS.near.forEach((n, i) => {
        if (n.d > range * 1.05 || /AIRPORT|RNW|FIX|WPT/.test(n.type)) return;
        const p = P(n.lat, n.lon); navSymbol(g, n, p[0], p[1]);
        if (i < 40 && n.id) T(g, n.id, p[0] + 11, p[1] + 20, 14, COL.green);
      });
    }
    if (wps.length) {
      g.strokeStyle = COL.magenta; g.lineWidth = 2.6; g.beginPath(); g.moveTo(own[0], own[1]);
      for (let i = NS.leg; i < wps.length; i++) { const p = P(wps[i].lat, wps[i].lon); g.lineTo(p[0], p[1]); }
      g.stroke();
      if (S.showWpt) for (let i = NS.leg; i < wps.length; i++) {
        const w = wps[i], p = P(w.lat, w.lon), act = i === NS.leg, col = act ? COL.magenta : COL.white;
        ndStar(g, p[0], p[1], 10, col);
        const nm = String(w.ident || w.id || w.name || '');
        if (nm && nm !== 'FIX') T(g, nm, p[0] + 11, p[1] + 24, 14, col, 'left');
        const c = ndConstraint(w.alt); if (c) T(g, c, p[0] + 11, p[1] + 40, 14, COL.white, 'left');
      }
    }
    g.restore();

    if (!plan) {
      // dotted track line
      g.save(); g.translate(cx, cy); g.rotate(trkRel * D2R);
      g.setLineDash([2, 6]); g.strokeStyle = COL.white; g.lineWidth = 1.3; g.beginPath(); g.moveTo(0, -26); g.lineTo(0, -r); g.stroke();
      g.restore();
      // altitude-capture arc (green)
      const ap = (window.geofs && geofs.autopilot) || {}, selAlt = ap.on && ap.values ? num(ap.values.altitude, NaN) : NaN;
      if (isFinite(selAlt) && Math.abs(vs) > 200 && NS.gs > 60 && (selAlt - alt) * vs > 0 && Math.abs(selAlt - alt) > 150) {
        const rad = Math.abs(selAlt - alt) / Math.abs(vs) * NS.gs / 60 * pp;
        if (rad < r * 0.98 && rad > 30) {
          const c0 = (trkRel - 90) * D2R;
          g.save(); g.strokeStyle = COL.green; g.lineWidth = 3; g.beginPath(); g.arc(cx, cy, rad, c0 - 0.3, c0 + 0.3); g.stroke(); g.restore();
        }
      }
      // turn trend
      if (Math.abs(NS.turn) > 0.15 && NS.gs > 60) {
        g.save(); g.strokeStyle = COL.green; g.lineWidth = 2.5; g.setLineDash([9, 7]); g.beginPath(); g.moveTo(cx, cy);
        let x = 0, y = 0; const sp = NS.gs / 3600;
        for (let t = 2; t <= 90; t += 2) { const th = (trkRel + NS.turn * t) * D2R; x += Math.sin(th) * sp * 2; y += Math.cos(th) * sp * 2; g.lineTo(cx + x * pp, cy - y * pp); if (Math.hypot(x, y) * pp > r) break; }
        g.stroke(); g.restore();
      }
    }

    // ---- compass (arc on MAP, full rose on PLAN)
    g.save(); g.beginPath(); g.rect(0, 0, W, sepY); g.clip();
    g.translate(cx, mcy); g.strokeStyle = COL.white; g.lineWidth = 1.8;
    g.beginPath(); if (plan) g.arc(0, 0, R, 0, Math.PI * 2); else g.arc(0, 0, R, -Math.PI * 0.5 - 1.4, -Math.PI * 0.5 + 1.4); g.stroke();
    const lim = plan ? 181 : 80;
    for (let a = 0; a < 360; a += 5) {
      const rel = angDiff(a, cref); if (Math.abs(rel) > lim) continue;
      const rad = (rel - 90) * D2R, len = a % 10 === 0 ? 17 : 9;
      g.beginPath(); g.moveTo(Math.cos(rad) * R, Math.sin(rad) * R); g.lineTo(Math.cos(rad) * (R - len), Math.sin(rad) * (R - len)); g.stroke();
      if (a % 30 === 0) {
        g.save(); g.translate(Math.cos(rad) * (R - 38), Math.sin(rad) * (R - 38)); g.rotate(rel * D2R);
        T(g, plan && a % 90 === 0 ? 'NESW'[a / 90] : String(a / 10), 0, 8, 22, COL.white, 'center'); g.restore();
      }
    }
    if (!plan) {
      const brel = angDiff(NS.apHdg(), ref);
      if (Math.abs(brel) < 80) { g.save(); g.rotate(brel * D2R); headingBug(g, r); g.restore(); }
    }
    g.restore();

    // ---- own-ship
    if (plan) {
      g.save(); g.translate(own[0], own[1]); g.rotate(NS.hdg * D2R);
      poly(g, [[0, -16], [-11, 11], [11, 11]], '#000', COL.white, 2.2); seg(g, 0, 11, 0, 19, COL.white, 2.2);
      g.restore();
    } else {
      g.save(); g.setLineDash([1.5, 6]); g.strokeStyle = COL.white; g.lineWidth = 3; g.beginPath(); g.arc(cx, cy, 25, 0, Math.PI * 2); g.stroke(); g.restore();
      poly(g, [[cx, cy - 22], [cx - 14, cy + 14], [cx + 14, cy + 14]], '#000', COL.white, 2.2);
      seg(g, cx, cy + 14, cx, cy + 24, COL.white, 2.2);
      let xtk = 0;
      if (NS.leg > 0 && wps[NS.leg] && wps[NS.leg - 1]) {
        const a = wps[NS.leg - 1], b = wps[NS.leg];
        const d13 = distNm(a.lat, a.lon, NS.lat, NS.lon) / 3440.065, t13 = brg(a.lat, a.lon, NS.lat, NS.lon), t12 = brg(a.lat, a.lon, b.lat, b.lon);
        xtk = Math.asin(Math.sin(d13) * Math.sin((t13 - t12) * D2R)) * 3440.065;
      }
      T(g, Math.abs(xtk).toFixed(1), cx, cy + 42, 17, COL.white, 'center');
      const rnp = alt > 10000 ? '2.00' : '1.00';
      T(g, 'RNP', cx - 30, cy + 58, 13, COL.green, 'center', 600); T(g, rnp, cx - 30, cy + 73, 14, COL.green, 'center', 600);
      T(g, 'ANP', cx + 30, cy + 58, 13, COL.green, 'center', 600); T(g, '0.03', cx + 30, cy + 73, 14, COL.green, 'center', 600);

      // header: TRK/HDG [box] MAG
      g.fillStyle = COL.bg; g.strokeStyle = COL.white; g.lineWidth = 2; g.fillRect(cx - 32, 30, 64, 34); g.strokeRect(cx - 32, 30, 64, 34);
      T(g, String(Math.round(ref) % 360).padStart(3, '0'), cx, 58, 28, COL.white, 'center', 600);
      T(g, S.ndMode === 'trk' ? 'TRK' : 'HDG', cx - 40, 56, 22, COL.green, 'right', 600); T(g, 'MAG', cx + 40, 56, 22, COL.green, 'left', 600);
      g.fillStyle = COL.white; g.beginPath(); g.moveTo(cx - 8, 68); g.lineTo(cx + 8, 68); g.lineTo(cx, 79); g.closePath(); g.fill();
    }

    // ---- corner data
    T(g, 'GS', 6, 22, 16, COL.white); T(g, String(Math.round(NS.gs)), 30, 22, 24, COL.white, 'left', 600);
    T(g, 'TAS', 6, 46, 14, COL.white); T(g, String(Math.round(NS.tas)), 34, 46, 21, COL.white, 'left', 600);
    box(g, 96, 6, 54, 40, '#000', COL.white, 1.5);
    T(g, 'RANGE', 123, 19, 10, COL.white, 'center'); T(g, String(range), 123, 41, 22, COL.white, 'center', 600);
    if (wps[NS.leg]) {
      const w = wps[NS.leg], d = distNm(NS.lat, NS.lon, w.lat, w.lon), eta = new Date(Date.now() + (NS.gs > 30 ? d / NS.gs * 3600e3 : 0));
      const hhmm = String(eta.getUTCHours()).padStart(2, '0') + String(eta.getUTCMinutes()).padStart(2, '0');
      T(g, String(w.ident || w.id || w.name || 'WPT'), W - 8, 22, 22, COL.magenta, 'right', 600);
      T(g, hhmm + '.' + Math.floor(eta.getUTCSeconds() / 6) + 'z', W - 8, 46, 21, COL.white, 'right');
      T(g, d.toFixed(1) + 'NM', W - 8, 69, 21, COL.white, 'right');
    }
    let ly = Math.max(96, cy - 150); [['ARPT', S.showArpt], ['WPT', S.showWpt], ['STA', S.showSta]].forEach(([s, on]) => { if (on) { T(g, s, 8, ly, 16, COL.cyan); ly += 19; } });
    // VOR L / VOR R read-outs (no needles)
    const vb = sepY - 58;
    [[0, 8, 'left', 'VOR L'], [1, W - 8, 'right', 'VOR R']].forEach(([i, x, al, lab]) => {
      const n = NS.tuned[i], d = n ? distNm(NS.lat, NS.lon, n.lat, n.lon) : 999, hasDme = n && /DME|VORTAC|TACAN/.test(n.type);
      T(g, lab, x, vb, 18, COL.green, al, 600);
      T(g, n && d <= 130 ? n.id : '---', x, vb + 20, 18, COL.green, al, 600);
      T(g, 'DME ' + (n && hasDme && d <= 130 ? d.toFixed(1) : '---'), x, vb + 40, 18, COL.green, al, 600);
    });

    drawVert(g, W, sepY, VH);
    ndTabs(g, W, plan ? 'plan' : 'map');
  }

  /* ------------------------------------------------------------- EICAS --- */
  // 270-degree dial: starts at 9 o'clock, runs anticlockwise through the bottom to 12 o'clock; value box on the right
  function eicasDial(g, cx, cy, val, max, red, fmt, tick) {
    const r = 52, a0 = Math.PI, sw = Math.PI * 1.5, ang = x => a0 - sw * clamp(x / max, 0, 1);
    if (val > 0.01) { g.fillStyle = '#6a6e73'; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r - 1, a0, ang(val), true); g.closePath(); g.fill(); }
    g.strokeStyle = COL.white; g.lineWidth = 1.6; g.beginPath(); g.arc(cx, cy, r, a0, a0 - sw, true); g.stroke();
    if (red < max) { g.strokeStyle = COL.red; g.lineWidth = 4; g.beginPath(); g.arc(cx, cy, r, ang(red), a0 - sw, true); g.stroke(); }
    if (tick) { const a = ang(tick); seg(g, cx + Math.cos(a) * (r - 7), cy + Math.sin(a) * (r - 7), cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5), COL.green, 2.5); }
    const na = ang(val); seg(g, cx, cy, cx + Math.cos(na) * (r - 2), cy + Math.sin(na) * (r - 2), val > red ? COL.red : COL.white, 2);
    box(g, cx - 10, cy - 13, 61, 26, '#000', COL.white, 1.6);
    T(g, fmt(val), cx + 46, cy + 8, 23, val > red ? COL.red : COL.white, 'right', 600);
  }
  function eicasVal(g, x, yc, w, str, col) {
    box(g, x, yc - 12, w, 24, '#000', COL.white, 1.5);
    T(g, str, x + w - 5, yc + 8, 21, col || COL.white, 'right', 600);
  }

  function drawEICAS(g, W, PH) {
    const e = engines(), s = gearFlaps(), v = V(), ctl = window.controls || {}, inst = geofs.aircraft.instance, fu = fuelData();
    updateNS();
    const RW = 457, RH = 686, k = Math.min(W / RW, PH / RH);
    const alt = num(v.altitude), vs = num(v.verticalSpeed !== undefined ? v.verticalSpeed : v.climbrate), ground = !!inst.groundContact;
    g.save(); g.translate((W - RW * k) / 2, (PH - RH * k) / 2); g.scale(k, k);

    // ---- TAT + thrust mode / limit (FMC link kept)
    const sat = alt < 36089 ? 15 - 1.98 * alt / 1000 : -56.5, mach = clamp(NS.tas / (38.97 * Math.sqrt(sat + 273.15)), 0, 2);
    const tat = (sat + 273.15) * (1 + 0.19 * mach * mach) - 273.15;
    T(g, 'TAT', 6, 13, 11, COL.cyan); T(g, (tat >= 0 ? '+' : '') + Math.round(tat) + 'c', 30, 13, 13, COL.green, 'left', 600);
    let mode = ground ? ['TO', 104.5] : (vs > 500 ? ['CLB', 96.0] : ['CRZ', 92.0]);
    const th = thrustSel(ground);
    if (th && mode[0] !== 'CRZ') {
      const dto = ground && th.flexOn && th.assumed !== null;
      mode = [(dto ? 'D-' : '') + mode[0] + (th.derate > 0 ? '-' + th.derate : ''), mode[1] * th.limit];
      if (dto) T(g, th.assumed + 'c', 150, 13, 13, COL.green, 'left', 600);
    }
    T(g, mode[0], 114, 13, 13, COL.green, 'center', 600);

    // ---- dials: TPR / N1 / EGT / N2
    const cols = [64, 180], rowY = [60, 150, 242, 332];
    const tprOf = x => (x.run ? 1.0 + 0.55 * x.n1 / 100 : 0);
    [0, 1].forEach(i => {
      eicasDial(g, cols[i], rowY[0], tprOf(e[i]), 1.8, 1.65, x => (x < 0.05 ? '0.0' : x.toFixed(2)));
      eicasDial(g, cols[i], rowY[1], e[i].n1, 110, 104, x => x.toFixed(1), mode[1]);
      eicasDial(g, cols[i], rowY[2], e[i].egt, 1000, 930, x => String(Math.round(x)));
      eicasDial(g, cols[i], rowY[3], e[i].n2, 120, 105, x => x.toFixed(1));
    });
    [['TPR', 0], ['N1', 1], ['EGT', 2], ['N2', 3]].forEach(([l, i]) => T(g, l, 118, rowY[i] + 58, 12, COL.cyan, 'center'));

    // ---- N3 / FF / oil / vibration, with the two vertical guide lines
    seg(g, 85, 468, 85, 684, COL.white, 1.2); seg(g, 144, 468, 144, 684, COL.white, 1.2);
    const n3 = x => (x.run ? 60 + 0.4 * x.n1 : 0), rowTxt = (l, y) => T(g, l, 114.5, y + 4, 12, COL.cyan, 'center');
    eicasVal(g, 15, 418, 60, n3(e[0]).toFixed(1)); eicasVal(g, 152, 418, 60, n3(e[1]).toFixed(1)); rowTxt('N3', 418);
    eicasVal(g, 15, 453, 60, e[0].ff.toFixed(1)); eicasVal(g, 152, 453, 60, e[1].ff.toFixed(1)); rowTxt('FF', 453);
    poly(g, [[93, 453], [100, 449], [100, 457]], COL.white); poly(g, [[136, 453], [129, 449], [129, 457]], COL.white);
    eicasVal(g, 39, 497, 42, String(Math.round(e[0].oilP))); eicasVal(g, 151, 497, 42, String(Math.round(e[1].oilP)));
    T(g, 'OIL', 114.5, 493, 11, COL.cyan, 'center'); T(g, 'PRESS', 114.5, 507, 11, COL.cyan, 'center');
    eicasVal(g, 39, 570, 34, String(Math.round(e[0].oilT))); eicasVal(g, 151, 570, 40, String(Math.round(e[1].oilT)));
    T(g, 'OIL', 114.5, 566, 11, COL.cyan, 'center'); T(g, 'TEMP', 114.5, 580, 11, COL.cyan, 'center');
    eicasVal(g, 18, 615, 56, e[0].run ? '100' : '0'); eicasVal(g, 153, 615, 56, e[1].run ? '100' : '0'); rowTxt('OIL QTY', 615);
    eicasVal(g, 18, 662, 56, e[0].vib.toFixed(1)); eicasVal(g, 153, 662, 56, e[1].vib.toFixed(1)); rowTxt('VIB', 662);
    poly(g, [[93, 662], [100, 658], [100, 666]], COL.white); poly(g, [[136, 662], [129, 658], [129, 666]], COL.white);

    // ---- CAS messages
    const msgs = [];
    if (fu && fu.left <= 0) { msgs.push(['FUEL PRESS ENG L+R', 'r']); msgs.push(['ENG SHUTDOWN', 'r']); }
    else if (fu && fu.left < fu.cap * 0.1) msgs.push(['FUEL QTY LOW', 'a']);
    if (s.gear > 0.01 && s.gear < 0.99 && !ground) msgs.push(['GEAR DISAGREE', 'a']);
    if (ctl.parkingBrake || v.parkingBrake) msgs.push(['PARKING BRAKE', 'a']);
    if (ctl.airbrakes && ctl.airbrakes.position > 0.05) msgs.push(['SPEEDBRAKES EXTENDED', 'a']);
    if (!e[0].run && !e[1].run && v.enginesOn === false && !(fu && fu.left <= 0)) msgs.push(['ENG SHUTDOWN', 'a']);
    if (!fu) msgs.push(['FUEL DATA NO MOD', 'a']);
    const room = Math.max(0, 7 - msgs.length);
    if (room) recentAnnounces().slice(-room).forEach(t => msgs.push([t, 'm']));
    msgs.slice(0, 7).forEach((m, i) => T(g, m[0], m[1] === 'm' ? 263 : 257, 20 + i * 18.5, 16, m[1] === 'r' ? COL.red : m[1] === 'm' ? '#f7a600' : COL.amber, 'left'));

    // ---- APU / STATUS
    if (ground) T(g, 'APU RUNNING', 257, 201, 17, COL.white, 'left');
    T(g, 'STATUS', 352, 222, 11, COL.cyan, 'center');
    box(g, 334, 230, 36, 22, '#000', COL.white, 1.3);
    g.save(); g.beginPath(); g.rect(335, 231, 34, 20); g.clip();
    for (let x = 320; x < 380; x += 6) seg(g, x, 252, x + 22, 230, COL.white, 1);
    g.restore();

    // ---- GEAR
    const down = s.gear <= 0.01, transit = s.gear > 0.01 && s.gear < 0.99;
    [[296, 28], [377, 26]].forEach(([x, w]) => {
      if (down) { box(g, x, 258, w, 23, '#000', COL.green, 1.6); T(g, 'DN', x + w / 2, 276, 15, COL.green, 'center', 600); }
      else if (transit) { box(g, x, 258, w, 23, '#000', COL.red, 1.6); }
    });
    T(g, 'GEAR', 347, 276, 12, COL.cyan, 'center');

    // ---- FLAPS (two bars, FLAPS letters between, magenta target line, detent number)
    const bars = [318, 356], fTop = 313, fBot = 397, y1 = 330;
    bars.forEach((x, i) => {
      box(g, x, fTop, 20, fBot - fTop, '#8c8f93'); box(g, x, y1, 20, fBot - y1, '#f2f4f6', COL.white, 1.2);
      seg(g, x + (i ? 2 : 2), i ? fTop + 6 : fTop + 6, x + 18, i ? fTop + 3 : fTop + 3, COL.green, 2);
      const yt = y1 + s.flapTgt * (fBot - y1 - 2), ya = y1 + s.flap * (fBot - y1 - 2);
      if (Math.abs(s.flap - s.flapTgt) > 0.01) seg(g, x, ya, x + 20, ya, COL.green, 2);
      seg(g, x - 2, yt, x + 22, yt, COL.magenta, 2);
    });
    'FLAPS'.split('').forEach((c, i) => T(g, c, 347, 326 + i * 13, 12, COL.cyan, 'center'));
    const deg = [0, 1, 5, 15, 20, 25, 30], near = f => deg.reduce((a, b) => (Math.abs(b - f * 30) < Math.abs(a - f * 30) ? b : a));
    T(g, String(near(s.flapTgt)), 384, y1 + s.flapTgt * (fBot - y1 - 2) + 6, 16, Math.abs(s.flap - s.flapTgt) > 0.01 ? COL.magenta : COL.green, 'left', 600);

    // ---- STAB
    const stab = clamp(5 + num(ctl.elevatorTrim, 0) * 10, 0, 15);
    'STAB'.split('').forEach((c, i) => T(g, c, 318, 418 + i * 13.5, 12, COL.cyan, 'center'));
    T(g, 'ND', 283, 411, 11, COL.white, 'center'); T(g, 'NU', 283, 476, 11, COL.white, 'center');
    seg(g, 298, 410, 298, 470, COL.white, 1.2);
    const sy = 410 + stab / 15 * 60; poly(g, [[299, sy], [309, sy - 5], [309, sy + 5]], COL.green);
    T(g, stab.toFixed(2), 237, 428, 15, COL.magenta, 'left', 600);
    box(g, 235, 435, 46, 22, '#000', COL.green, 1.6); T(g, stab.toFixed(2), 277, 452, 16, COL.green, 'right', 600);

    // ---- RUDDER TRIM
    const rt = num(ctl.rudderTrim, 0);
    T(g, rt < -0.001 ? 'L' : rt > 0.001 ? 'R' : '', 368, 428, 15, COL.white, 'left', 600);
    box(g, 380, 411, 40, 21, '#000', COL.white, 1.3); T(g, Math.abs(rt * 10).toFixed(1), 416, 427, 16, COL.white, 'right', 600);
    seg(g, 364, 451, 437, 451, COL.white, 1.3); seg(g, 364, 446, 364, 456, COL.white, 1.3); seg(g, 437, 446, 437, 456, COL.white, 1.3); seg(g, 400, 447, 400, 455, COL.white, 1.3);
    const rx = 400 + clamp(rt, -1, 1) * 36; poly(g, [[rx, 451], [rx - 5, 442], [rx + 5, 442]], COL.white);
    T(g, 'RUDDER TRIM', 400, 470, 11, COL.cyan, 'center');

    // ---- cabin pressure + outflow valves
    const cab = NS.cab, pr = hh => Math.pow(1 - 6.8756e-6 * hh, 5.2559), dp = Math.max(0, (pr(cab.alt) - pr(alt)) * 14.696);
    [['CAB ALT', 505, String(Math.round(cab.alt / 10) * 10)], ['RATE', 523, (cab.rate >= 0 ? '+' : '') + String(Math.round(cab.rate / 10) * 10)],
     ['ΔP', 541, dp.toFixed(1)], ['LDG ALT', 558, String(cab.ldg)]].forEach(([l, y, val]) => {
      T(g, l, 227, y, 11, COL.white, 'left'); T(g, val, 329, y + 1, 16, COL.white, 'right', 600);
    });
    T(g, 'AUTO', 332, 560, 9, COL.white, 'left');
    const frac = clamp(0.2 + dp / 12, 0, 1);
    [['FWD', 377, COL.white], ['AFT', 428, COL.white]].forEach(([l, x, c]) => {
      T(g, l, x, 502, 11, COL.cyan, 'center');
      g.strokeStyle = c; g.lineWidth = 1.6; g.beginPath(); g.arc(x, 531, 19, 0, Math.PI * 2); g.stroke();
      const a = Math.PI * (0.5 - frac); seg(g, x, 531, x + Math.cos(a) * 17, 531 + Math.sin(a) * 17, c, 2);
    });
    T(g, 'OP', 402, 516, 10, COL.white, 'center'); T(g, 'CL', 402, 552, 10, COL.white, 'center');

    // ---- fuel panel
    box(g, 228, 574, 229, 112, '#47494c');
    let L = '--.-', C = '--.-', R = '--.-', tot = '--.-';
    if (fu) {
      const main = 0.28 * fu.cap, c = Math.max(0, fu.left - 2 * main), m = Math.min(main, (fu.left - c) / 2);
      L = kg1000(m); C = kg1000(c); R = kg1000(m); tot = kg1000(fu.left);
    }
    const low = fu && fu.left < fu.cap * 0.1;
    g.strokeStyle = COL.white; g.lineWidth = 1.4; rr(g, 271, 586, 143, 20, 7); g.stroke();
    g.fillStyle = '#47494c'; g.fillRect(317, 578, 68, 16); T(g, 'FUEL QTY', 351, 591, 12, COL.cyan, 'center');
    [[L, 292], [C, 342], [R, 393]].forEach(([t2, x]) => T(g, t2, x, 601, 16, low ? COL.amber : COL.white, 'center', 600));
    let gw = '--.-';
    try { const mass = num(inst.definition && inst.definition.mass, 0); if (mass > 0) gw = (S.fuelUnit === 'lb' ? mass * 2.20462 / 1000 : mass / 1000).toFixed(1); } catch (x) {}
    T(g, 'GROSS WT', 234, 620, 12, COL.cyan, 'left'); box(g, 234, 626, 56, 23, '#000', COL.white, 1.2); T(g, gw, 286, 643, 17, COL.white, 'right', 600);
    T(g, S.fuelUnit === 'lb' ? 'LBS X' : 'KGS X', 330, 635, 11, COL.white, 'center'); T(g, '1000', 330, 648, 11, COL.white, 'center');
    T(g, 'TOTAL FUEL', 380, 620, 12, COL.cyan, 'center'); box(g, 374, 626, 76, 23, '#000', COL.white, 1.2); T(g, tot, 446, 643, 18, low ? COL.amber : COL.white, 'right', 600);
    T(g, 'SAT', 238, 674, 12, COL.cyan, 'left'); box(g, 260, 658, 38, 22, '#000', COL.white, 1.2); T(g, Math.round(sat) + 'c', 294, 675, 16, COL.white, 'right', 600);
    T(g, 'FUEL', 406, 667, 11, COL.cyan, 'center'); T(g, 'TEMP', 406, 680, 11, COL.cyan, 'center');
    const ft = Math.round(clamp(sat + 25, -37, 25));
    box(g, 420, 662, 34, 22, '#000', COL.white, 1.2); T(g, ft + 'c', 450, 679, 16, COL.white, 'right', 600);

    g.restore();
  }

  /* ================================================================== *
   * SCREEN COMPOSITION  (bezel inset, glass, ND | EICAS)
   * ================================================================== */
  function pane(g, x, y, pw, ph, kind) {
    const s = pw / 512, PH = ph / s;
    g.save(); g.beginPath(); g.rect(x, y, pw, ph); g.clip();
    g.translate(x, y); g.scale(s, s);
    if (kind === 'nd') drawND(g, 512, PH); else drawEICAS(g, 512, PH);
    g.restore();
  }
  function drawScreen(g, LW, LH, content) {
    g.fillStyle = '#000'; g.fillRect(0, 0, LW, LH);
    const ins = S.inset, x0 = ins, y0 = ins, w = LW - 2 * ins, h = LH - 2 * ins;
    g.save(); rr(g, x0, y0, w, h, 10); g.clip();
    g.fillStyle = COL.bg; g.fillRect(x0, y0, w, h);
    if (content === 'nd' || content === 'eicas') {
      const pw = Math.min(w, h); pane(g, x0 + (w - pw) / 2, y0, pw, h, content);
    } else {
      const hw = w / 2;
      pane(g, x0, y0, hw, h, 'nd'); pane(g, x0 + hw, y0, hw, h, 'eicas');
      g.strokeStyle = '#1b2227'; g.lineWidth = 2; g.beginPath(); g.moveTo(x0 + hw, y0); g.lineTo(x0 + hw, y0 + h); g.stroke();
    }
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h);
    gr.addColorStop(0, 'rgba(255,255,255,0.05)'); gr.addColorStop(0.45, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,0.02)');
    g.fillStyle = gr; g.fillRect(x0, y0, w, h);
    g.restore();
    g.strokeStyle = 'rgba(110,120,130,.45)'; g.lineWidth = 1.5; rr(g, x0, y0, w, h, 10); g.stroke();
  }

  const shots = {};
  function offscreen(key, w, h, LW, LH, fn) {
    let s = shots[key];
    if (!s || s.c.width !== w || s.c.height !== h) {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      s = shots[key] = { c, x: c.getContext('2d'), t: 0 }; boostLines(s.x);
    }
    const now = performance.now();
    if (now - s.t > 30) {
      s.t = now;
      s.x.save(); s.x.setTransform(w / LW, 0, 0, h / LH, 0, 0);
      try { fn(s.x); S.painted++; }
      catch (e) { if (!S.err) { S.err = 1; console.error('[G787] draw failed', e); } s.c.width = w; boostLines(s.x); }
      s.x.restore();
    }
    return s.c;
  }
  function shot(content, w, h) {
    const LW = Math.round(512 * S.aspect), LH = 512;
    return offscreen('s:' + content, w, h, LW, LH, g => drawScreen(g, LW, LH, content));
  }

  /* ================================================================== *
   * (A) ALTIMETER: painted into the model's own PFD canvas
   * ================================================================== */
  const text = (x, s, px, py, size, color, align) => T(x, s, px, py, size, color, align, 600);
  const ALT_W = 220, ALT_H = 300;
  function altData() {
    const v = V(), ap = (window.geofs && geofs.autopilot) || {};
    return { alt: num(v.altitude), agl: num(v.haglFeet), vs: num(v.verticalSpeed),
             pitch: num(v.atilt), roll: num(v.aroll), selAlt: ap.on && ap.values ? num(ap.values.altitude, NaN) : NaN };
  }
  function drawAltLayer(x, w, h, d) {
    x.clearRect(0, 0, w, h);
    const topH = 18, botH = 18, tx0 = 2, tx1 = 126, ty0 = topH, ty1 = h - botH;
    const tapeH = ty1 - ty0, mid = ty0 + tapeH / 2, win = 600, ppf = tapeH / win;

    x.fillStyle = 'rgba(15,30,60,0.38)'; x.fillRect(tx0, ty0, tx1 - tx0, tapeH);
    x.save();
    x.beginPath(); x.rect(tx0, ty0, tx1 - tx0, tapeH); x.clip();
    const lo = Math.floor((d.alt - win / 2) / 20) * 20;
    for (let t = lo; t <= d.alt + win / 2 + 20; t += 20) {
      const y = mid - (t - d.alt) * ppf;
      if (t % 100 === 0) {
        x.strokeStyle = COL.white; x.lineWidth = 1.5;
        x.beginPath(); x.moveTo(tx0, y); x.lineTo(tx0 + 9, y); x.stroke();
        text(x, String(t), tx0 + 12, y + 4, 13, COL.white, 'left');
      } else {
        x.strokeStyle = COL.white; x.lineWidth = 1;
        x.beginPath(); x.arc(tx0 + 4, y, 1.8, 0, Math.PI * 2); x.stroke();
      }
    }
    if (!isNaN(d.selAlt)) {
      const by = mid - (d.selAlt - d.alt) * ppf;
      if (by > ty0 && by < ty1) {
        x.fillStyle = COL.magenta;
        x.beginPath(); x.moveTo(tx1, by); x.lineTo(tx1 - 12, by - 6); x.lineTo(tx1 - 12, by + 6); x.fill();
      }
    }
    x.restore();
    x.strokeStyle = COL.white; x.lineWidth = 1.5; x.strokeRect(tx0, ty0, tx1 - tx0, tapeH);

    const bx = 18, bw = 104, bh = 30, by0 = mid - bh / 2;
    x.fillStyle = '#000'; x.fillRect(bx, by0, bw, bh);
    x.strokeStyle = COL.white; x.lineWidth = 1.5; x.strokeRect(bx, by0, bw, bh);
    const a = Math.abs(d.alt);
    text(x, (d.alt < 0 ? '-' : '') + String(Math.floor(a / 100)).padStart(3, '0'), bx + 5, mid + 9, 27, COL.white, 'left');
    const v100 = a % 100, base = Math.floor(v100 / 20) * 20, frac = (v100 % 20) / 20, lh = 20;
    x.save();
    x.beginPath(); x.rect(bx + 58, by0 + 1, bw - 59, bh - 2); x.clip();
    for (let k = -1; k <= 2; k++) {
      const val = (((base + k * 20) % 100) + 100) % 100;
      text(x, String(val).padStart(2, '0'), bx + bw - 5, mid + 7 + (k - frac) * lh, 18, COL.white, 'right');
    }
    x.restore();
    x.fillStyle = COL.white;
    x.beginPath(); x.moveTo(bx + bw, mid); x.lineTo(bx + bw + 7, mid - 5); x.lineTo(bx + bw + 7, mid + 5); x.fill();

    x.fillStyle = '#000'; x.fillRect(tx0, 0, tx1 - tx0, topH - 2);
    x.strokeStyle = COL.dgrey; x.lineWidth = 1; x.strokeRect(tx0, 0, tx1 - tx0, topH - 2);
    text(x, isNaN(d.selAlt) ? '-----' : String(Math.round(d.selAlt)), tx1 - 4, 14, 15, isNaN(d.selAlt) ? COL.dgrey : COL.magenta, 'right');
    x.fillStyle = '#000'; x.fillRect(tx0, ty1 + 2, tx1 - tx0, botH - 2);
    if (d.agl < 2500) text(x, 'RA ' + Math.round(d.agl), tx0 + 4, h - 5, 13, d.agl < 200 ? COL.amber : COL.green, 'left');

    const vx0 = 150, vx1 = w - 2, vmid = mid, half = tapeH / 2 - 6;
    x.fillStyle = 'rgba(15,30,60,0.38)'; x.fillRect(vx0, ty0, vx1 - vx0, tapeH);
    x.strokeStyle = COL.white; x.lineWidth = 1.5; x.strokeRect(vx0, ty0, vx1 - vx0, tapeH);
    const vpos = vsv => {
      const s = Math.sign(vsv), m = Math.abs(vsv);
      const f = m <= 1000 ? m / 1000 * 0.5 : m <= 2000 ? 0.5 + (m - 1000) / 1000 * 0.35 : 0.85 + Math.min(1, (m - 2000) / 4000) * 0.15;
      return vmid - s * f * half;
    };
    [[-2000, '2'], [-1000, '1'], [0, ''], [1000, '1'], [2000, '2']].forEach(([val, lab]) => {
      const y = vpos(val);
      x.strokeStyle = COL.white; x.lineWidth = 1.2;
      x.beginPath(); x.moveTo(vx0, y); x.lineTo(vx0 + 7, y); x.stroke();
      if (lab) text(x, lab, vx0 + 11, y + 4, 12, COL.white, 'left');
    });
    const py = vpos(d.vs);
    x.strokeStyle = Math.abs(d.vs) > 3000 ? COL.amber : COL.white; x.lineWidth = 2.5;
    x.beginPath(); x.moveTo(vx1, vmid); x.lineTo(vx0 + 5, py); x.stroke();
    if (Math.abs(d.vs) >= 400) text(x, String(Math.round(Math.abs(d.vs) / 50) * 50), vx1 - 3, clamp(py + (d.vs > 0 ? -8 : 14), ty0 + 12, ty1 - 4), 12, COL.white, 'right');
  }

  let altCanvas = null;
  function getAltCanvas() {
    if (altCanvas) return altCanvas;
    const c = document.createElement('canvas');
    c.width = ALT_W * 2; c.height = ALT_H * 2;
    const x = c.getContext('2d'); x.scale(2, 2);
    return (altCanvas = { c, x });
  }
  function paintBackdrop(ctx, W, H, rx, ry, rw, rh, d) {
    if (CFG.backdrop === 'dark') {
      let col = '#000000';
      try { const p = ctx.getImageData(Math.max(0, W - 3), 3, 1, 1).data; col = 'rgb(' + p[0] + ',' + p[1] + ',' + p[2] + ')'; } catch (e) {}
      ctx.fillStyle = col; ctx.fillRect(rx, ry, rw, rh);
      return;
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
    ctx.translate(CFG.pfd.horizonX * W, CFG.pfd.horizonY * H);
    ctx.rotate(-d.roll * D2R * state.flip.adiRoll);
    ctx.translate(0, d.pitch * CFG.pfd.pxPerDeg * H * state.flip.adiPitch);
    ctx.fillStyle = '#1479d8'; ctx.fillRect(-4000, -4000, 8000, 4000);
    ctx.fillStyle = '#85601f'; ctx.fillRect(-4000, 0, 8000, 4000);
    ctx.restore();
  }
  function paintAltimeter(renderer) {
    const api = renderer && renderer.canvasAPI;
    if (!api || !api.canvas || !api.context) return;
    const ctx = api.context, W = api.canvas.width, H = api.canvas.height, R = CFG.altRect, d = altData();
    const rx = Math.round(R.x * W), ry = Math.round(R.y * H), rw = Math.round(R.w * W), rh = Math.round(R.h * H);
    const alt = getAltCanvas();
    drawAltLayer(alt.x, ALT_W, ALT_H, d);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    paintBackdrop(ctx, W, H, rx, ry, rw, rh, d);
    ctx.drawImage(alt.c, rx, ry, rw, rh);
    if (CFG.altGuide) { ctx.strokeStyle = '#ff0000'; ctx.lineWidth = 2; ctx.strokeRect(rx, ry, rw, rh); }
    ctx.restore();
  }

  /* ================================================================== *
   * 787 PFD  -- full replacement, drawn in a 1047 x 785 reference space:
   * AUX column left (x 0-343), attitude + tapes top right (y 0-500), nav rose bottom right.
   * MCP PANEL link: button lamps / switches are read from its DOM, selected values from
   * geofs.autopilot (the panel writes them there). Works without the panel too.
   * ================================================================== */
  const PFD_VMO = 330, REF_W = 1047, REF_H = 785;
  const P_W = '#f4f7fa', P_MAG = '#ff6cf0', P_GRN = '#2dff5e', P_CYN = '#33e6ff', P_AMB = '#ffc21a';
  const P_TAPE = 'rgba(52,62,80,.62)';
  const fin = (...a) => { for (const x of a) { const n = parseFloat(x); if (isFinite(n)) return n; } return NaN; };
  const pad3 = h => String(((Math.round(h) % 360) + 360) % 360).padStart(3, '0');
  const elById = id => document.getElementById(id);
  const lit = id => { const e = elById(id); return !!(e && e.classList.contains('on')); };
  const wpName = w => String((w && (w.ident || w.id || w.name)) || 'WPT').slice(0, 7);
  const zulu = ms => { const t = new Date(ms); return String(t.getUTCHours()).padStart(2, '0') + String(t.getUTCMinutes()).padStart(2, '0') + '.' + Math.floor(t.getUTCSeconds() / 6) + 'z'; };

  const FD = { trend: 0, k: 0, t: 0, toga: false, sign: { t: 0, p: 0, r: 0 } };
  // GeoFS attitude sign is learned from the flight path (climb = nose up, right turn = right bank)
  function attitude(v, ground) {
    const rawP = num(v.atilt), rawR = num(v.aroll), vs = num(v.verticalSpeed), now = performance.now();
    const dt = Math.min(0.5, FD.sign.t ? (now - FD.sign.t) / 1000 : 0); FD.sign.t = now;
    if (!ground) {
      FD.sign.p = Math.abs(vs) > 1500 && Math.abs(rawP) > 5 ? FD.sign.p + dt * Math.sign(rawP * vs) : 0;
      FD.sign.r = Math.abs(NS.turn) > 1.2 && Math.abs(rawR) > 10 && NS.gs > 80 ? FD.sign.r + dt * Math.sign(rawR * NS.turn) : 0;
      if (Math.abs(FD.sign.p) > 3) { const s = Math.sign(FD.sign.p); if (s !== S.pLearn) { S.pLearn = s; saveS(); } }
      if (Math.abs(FD.sign.r) > 3) { const s = Math.sign(FD.sign.r); if (s !== S.rLearn) { S.rLearn = s; saveS(); } }
    }
    const ps = S.pitchSign === 'auto' ? (S.pLearn || 1) : Number(S.pitchSign);
    const rs = S.rollSign === 'auto' ? (S.rLearn || 1) : Number(S.rollSign);
    return { pitch: rawP * ps, roll: rawR * rs };
  }

  function pfdData() {
    const v = V(), ap = (window.geofs && geofs.autopilot) || {}, av = ap.values || {}, modes = ap.modes || {};
    const inst = AC() || {}, ground = !!inst.groundContact, now = performance.now();
    const kias = num(v.kias), mach = num(v.mach), alt = num(v.altitude), vs = num(v.verticalSpeed);
    if (now - FD.t > 200) {
      if (FD.t) FD.trend = FD.trend * 0.85 + ((kias - FD.k) / ((now - FD.t) / 1000)) * 0.15;
      FD.k = kias; FD.t = now;
    }
    const mcp = !!elById('geofs-mcp-container'), on = !!ap.on;
    let selSpd = fin(av.speed, ap.speed);
    if (selSpd > 0 && selSpd < 2) selSpd = mach > 0.1 ? selSpd * kias / mach : selSpd * 661;   // Mach target
    const fdSw = ['fd-L', 'fd-R'].map(elById).filter(Boolean);
    const fdOn = S.fdShow && (!fdSw.length || fdSw.some(e => !e.classList.contains('off')));
    const mcpLnav = lit('btn-lnav') || lit('btn-nav');
    const spdHold = lit('btn-speed') || lit('btn-athr') || !!modes.speed || !!(window.geofs && geofs.autothrottle && geofs.autothrottle.on);
    const bankTxt = ((elById('wrap-hdg') || {}).title || '').match(/limit:\s*(\d+)/i);
    const att = attitude(v, ground);
    return {
      kias, mach, alt, vs, agl: num(v.haglFeet, 99999), ground, on, mcp, fdOn, pitch: att.pitch, roll: att.roll,
      hdg: ((num(v.heading360, num(v.heading)) % 360) + 360) % 360, tas: num(v.ktas, kias * 1.1),
      trend: clamp(FD.trend * 10, -60, 60), selSpd, selAlt: fin(av.altitude, ap.altitude),
      selHdg: fin(av.heading, av.targetHeading, av.course, ap.heading, ap.targetHeading),
      selVs: fin(av.verticalSpeed, av.climbRate, ap.verticalSpeed),
      mcpLnav, lnav: mcpLnav || !!modes.lnav || /^nav$/i.test(String(ap.mode || '')),
      hdgLit: lit('btn-hdgsel') || lit('btn-hdghold') || !!modes.heading,
      vnav: lit('btn-vnav') || !!modes.vnav, flch: lit('btn-flch') || lit('btn-lvlchg'),
      vsLit: lit('btn-vs') || !!modes.verticalSpeed, altLit: lit('btn-althld') || !!modes.altitude,
      spdHold, thr: lit('btn-thr'), atArm: lit('atsw') || spdHold,
      loc: lit('btn-loc') || lit('btn-vorloc') || !!modes.vorloc, app: lit('btn-app') || !!modes.approach,
      bankLim: bankTxt ? Number(bankTxt[1]) : 25
    };
  }

  // the waypoint LNAV is really steering to (MCP keeps its own index, so match it by bearing)
  function activeLeg(d) {
    const w = NS.wps || [];
    if (d.mcpLnav && isFinite(d.selHdg)) {
      for (let i = Math.max(0, NS.leg - 1); i < w.length && i <= NS.leg + 2; i++)
        if (Math.abs(angDiff(brg(NS.lat, NS.lon, w[i].lat, w[i].lon), d.selHdg)) < 1.5) return i;
    }
    return NS.leg;
  }

  // flight director + FMA: one function so the annunciation always matches the command bars
  function guidance(d) {
    const G = { at: '', roll: '', pitch: '', rollArm: '', pitchArm: '', bank: null, pitchErr: null };
    const wp = NS.wps && NS.wps[activeLeg(d)];
    const vertSel = d.vnav || d.flch || d.vsLit || d.altLit;

    if (d.ground) FD.toga = true;
    else if ((vertSel && d.agl > 400) || d.agl > 1000 || d.vs < -300) FD.toga = false;

    // ---- lateral
    let tgt = NaN;
    if (d.lnav && !d.mcpLnav && wp) tgt = brg(NS.lat, NS.lon, wp.lat, wp.lon);
    else tgt = d.selHdg;
    if (d.ground) {
      G.roll = 'TO/GA'; G.bank = 0;
      G.rollArm = d.lnav ? 'LNAV' : '';
    } else {
      G.roll = d.lnav ? 'LNAV' : (FD.toga && !d.hdgLit ? 'TO/GA' : 'HDG SEL');
      const t = G.roll === 'TO/GA' ? d.hdg : tgt;
      G.bank = isFinite(t) ? clamp(angDiff(t, d.hdg) * 1.2, -d.bankLim, d.bankLim) : 0;
    }
    if (d.app || d.loc) G.rollArm = 'LOC';
    if (d.app) G.pitchArm = 'G/S';
    else if (d.ground && d.vnav) G.pitchArm = 'VNAV';

    // ---- vertical
    const gamma = Math.atan2(d.vs / 60, Math.max(120, d.tas) * 1.6878) / D2R;
    const toVs = vsCmd => clamp(Math.atan2(vsCmd / 60, Math.max(120, d.tas) * 1.6878) / D2R - gamma, -8, 8);
    if (d.ground || FD.toga) {
      G.pitch = 'TO/GA';
      const v2 = Number(S.v2) || 0;
      const cmd = d.ground ? 8 : clamp(12 + (v2 ? (d.kias - (v2 + 15)) * 0.3 : 0), 6, 16);
      G.pitchErr = cmd - d.pitch;
      G.at = d.atArm ? 'THR REF' : '';
    } else {
      const dAlt = isFinite(d.selAlt) ? d.selAlt - d.alt : NaN;
      const near = isFinite(dAlt) && Math.abs(dAlt) < Math.max(150, Math.abs(d.vs) * 0.12);
      const toward = !d.vsLit || d.flch || d.vnav || !isFinite(d.selVs) || dAlt * d.selVs >= 0;
      const rate = isFinite(d.selVs) && Math.abs(d.selVs) >= 500 ? Math.abs(d.selVs) : 1800;
      let vsCmd = 0;
      if (near && toward) {
        G.pitch = d.vnav ? 'VNAV ALT' : 'ALT';
        vsCmd = clamp(dAlt * 5, -1200, 1200);
      } else if ((d.vnav || d.flch) && isFinite(dAlt)) {
        G.pitch = d.vnav ? 'VNAV SPD' : 'FLCH SPD';
        if (d.on && isFinite(d.selVs)) vsCmd = d.selVs;            // agree with the autopilot
        else {                                                     // hand flying: speed on pitch
          const spdVs = d.vs + (d.kias - (isFinite(d.selSpd) ? d.selSpd : d.kias)) * 100;
          vsCmd = dAlt > 0 ? clamp(spdVs, 500, 4000) : clamp(spdVs, -3500, -300);
        }
        G.at = d.atArm ? (dAlt > 0 ? 'THR REF' : 'IDLE') : '';
      } else if (d.vsLit && isFinite(d.selVs)) {
        G.pitch = 'V/S'; vsCmd = d.selVs;
      } else if (isFinite(dAlt)) {
        G.pitch = d.altLit ? 'ALT' : 'V/S';
        vsCmd = clamp(dAlt * 5, -rate, rate);
      }
      if (d.kias < 125 && d.agl > 1000 && !d.app) vsCmd = Math.min(vsCmd, d.vs - (125 - d.kias) * 100);   // low speed protection
      if (G.pitch) G.pitchErr = toVs(vsCmd);
    }
    if (!G.at) G.at = d.thr ? 'THR' : d.spdHold ? 'SPD' : '';
    if (!d.fdOn && !d.on) { G.roll = G.pitch = G.rollArm = G.pitchArm = ''; }
    if (!d.fdOn) { G.bank = null; G.pitchErr = null; }
    return G;
  }

  /* ---------------- drawing ---------------- */
  const poly = (g, pts, fill, stroke, lw) => {
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1.5; g.stroke(); }
  };
  const seg = (g, x1, y1, x2, y2, col, lw) => { g.strokeStyle = col; g.lineWidth = lw || 1.5; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
  const box = (g, x, y, w, h, fill, stroke, lw) => { if (fill) { g.fillStyle = fill; g.fillRect(x, y, w, h); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1.5; g.strokeRect(x, y, w, h); } };
  const clipRect = (g, x, y, w, h) => { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); };

  const ADI = { cx: 700, cy: 243, ppd: 5.2, x: 347, w: 700, h: 500 };
  function drawAttitude(g, d) {
    const A = ADI;
    clipRect(g, A.x, 0, A.w, A.h);
    g.save(); g.translate(A.cx, A.cy); g.rotate(-d.roll * D2R); g.translate(0, d.pitch * A.ppd);
    box(g, -1500, -1500, 3000, 1500, '#0b6fd4'); box(g, -1500, 0, 3000, 1500, '#71430c');
    seg(g, -1500, 0, 1500, 0, P_W, 2);
    g.restore();
    // pitch ladder
    clipRect(g, A.cx - 150, 138, 300, 260);
    g.translate(A.cx, A.cy); g.rotate(-d.roll * D2R); g.translate(0, d.pitch * A.ppd);
    for (let a = -60; a <= 60; a += 2.5) {
      if (!a) continue;
      const y = -a * A.ppd, major = a % 10 === 0, half = major ? 56 : a % 5 === 0 ? 27 : 12;
      seg(g, -half, y, half, y, P_W, 1.6);
      if (major) { T(g, Math.abs(a), -half - 6, y + 6, 17, P_W, 'right'); T(g, Math.abs(a), half + 6, y + 6, 17, P_W, 'left'); }
    }
    g.restore();
    // bank scale (ticks only), sky pointer, slip bar
    g.save(); g.translate(A.cx, A.cy);
    [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60].forEach(a => {
      const s = Math.sin(a * D2R), c = -Math.cos(a * D2R), len = Math.abs(a) % 30 === 0 ? 24 : 13;
      seg(g, s * 132, c * 132, s * (132 + len), c * (132 + len), P_W, 1.8);
    });
    poly(g, [[0, -132], [-9, -147], [9, -147]], P_W);
    g.rotate(-d.roll * D2R);
    poly(g, [[0, -131], [-12, -112], [12, -112]], null, d.roll > 35 || d.roll < -35 ? P_AMB : P_W, 1.8);
    box(g, -13, -110, 26, 6, null, P_W, 1.5);
    g.restore();
    g.restore();
  }
  function drawAircraftSymbol(g) {
    const { cx, cy } = ADI;
    [-1, 1].forEach(s => poly(g, [[cx + s * 140, cy - 5], [cx + s * 70, cy - 5], [cx + s * 70, cy + 24], [cx + s * 81, cy + 24], [cx + s * 81, cy + 6], [cx + s * 140, cy + 6]], '#000', P_W, 1.8));
    box(g, cx - 5, cy - 5, 10, 10, null, P_W, 2);
  }
  function drawFD(g, d, G) {
    if (G.bank === null && G.pitchErr === null) return;
    const { cx, cy, ppd } = ADI;
    const x = cx + clamp(((G.bank === null ? d.roll : G.bank) - d.roll) * 3, -90, 90);
    const y = cy - clamp((G.pitchErr || 0) * ppd * 1.3, -80, 80);
    if (G.pitchErr !== null) seg(g, cx - 100, y, cx + 100, y, P_MAG, 3);
    if (G.bank !== null) seg(g, x, cy - 100, x, cy + 100, P_MAG, 3);
  }

  const fmaSeen = [{}, {}, {}];
  function drawFMA(g, d, G) {
    const cols = [[545, G.at, ''], [648, G.roll, G.rollArm], [751, G.pitch, G.pitchArm]], now = performance.now();
    cols.forEach(([x, mode, arm], i) => {
      box(g, x, 5, 98, 36, 'rgba(40,55,80,.55)');
      const m = fmaSeen[i];
      if (m.mode !== mode) { m.mode = mode; m.t = now; }
      if (mode) { T(g, mode, x + 49, 22, 18, P_GRN, 'center', 600); if (now - m.t < 10000) box(g, x + 2, 6, 94, 18, null, P_GRN, 1.5); }
      if (arm) T(g, arm, x + 49, 37, 14, P_W, 'center');
    });
    seg(g, 645.5, 6, 645.5, 40, P_W, 1.5); seg(g, 748.5, 6, 748.5, 40, P_W, 1.5);
    const status = d.on ? 'A/P' : d.fdOn ? 'FLT DIR' : '';
    if (status) T(g, status, ADI.cx, 82, 24, P_GRN, 'center', 600);
  }

  function drawSpeedTape(g, d) {
    const x = 472, w = 70, y0 = 60, y1 = 440, mid = ADI.cy, ppk = 3.1, xr = x + w;
    const Y = v => mid - (v - Math.max(30, d.kias)) * ppk;
    box(g, x, y0, w, y1 - y0, P_TAPE);
    clipRect(g, x, y0, w + 22, y1 - y0);
    for (let v = 30; v <= 500; v += 10) {
      const y = Y(v); if (y < y0 - 10 || y > y1 + 10) continue;
      seg(g, xr - 11, y, xr, y, P_W, 1.6);
      if (v % 20 === 0) T(g, v, xr - 17, y + 7, 20, P_W, 'right');
    }
    for (let v = PFD_VMO, k = 0; v < PFD_VMO + 80; v += 5, k++) box(g, xr - 6, Y(v + 5), 6, 5 * ppk, k % 2 ? '#000' : '#ff3b30');
    if (d.agl < 1500) [['V1', S.v1], ['VR', S.vr], ['V2', S.v2]].forEach(([n, s]) => {
      if (!Number(s)) return; const y = Y(Number(s)); seg(g, xr - 6, y, xr + 5, y, P_GRN, 2); T(g, n, xr + 7, y + 5, 14, P_GRN);
    });
    if (Math.abs(d.trend) > 2) {
      const ty = mid - d.trend * ppk, s = d.trend > 0 ? 1 : -1;
      seg(g, xr - 3, mid, xr - 3, ty, P_GRN, 2); seg(g, xr - 3, ty, xr - 8, ty + s * 9, P_GRN, 2); seg(g, xr - 3, ty, xr + 2, ty + s * 9, P_GRN, 2);
    }
    if (isFinite(d.selSpd)) { const y = clamp(Y(d.selSpd), y0, y1); poly(g, [[xr - 4, y], [xr + 7, y - 10], [xr + 21, y - 10], [xr + 21, y + 10], [xr + 7, y + 10]], null, P_MAG, 2); }
    g.restore();
    box(g, 473, 28, 67, 26, '#000');
    if (isFinite(d.selSpd)) T(g, Math.round(d.selSpd), 506, 49, 24, P_MAG, 'center', 600);
    // readout window with rolling units digit
    poly(g, [[470, mid - 27], [521, mid - 27], [521, mid - 9], [531, mid], [521, mid + 9], [521, mid + 27], [470, mid + 27]], '#000', P_W, 1.8);
    const k = Math.max(30, d.kias), whole = Math.floor(k), frac = k - whole;
    T(g, Math.floor(whole / 10), 502, mid + 11, 34, P_W, 'right', 500);
    clipRect(g, 502, mid - 26, 19, 52);
    for (let i = -2; i <= 2; i++) T(g, (((whole + i) % 10) + 10) % 10, 504, mid + 11 - (i - frac) * 27, 34, P_W, 'left', 500);
    g.restore();
    if (d.mach >= 0.3) T(g, d.mach.toFixed(3).replace(/^0/, ''), 502, 478, 28, P_W, 'center', 600);
  }

  function altText(g, val, xr, y, big, small, col) {
    const a = Math.abs(Math.round(val)), th = Math.floor(a / 1000), sign = val < 0 ? '-' : '';
    if (th) { T(g, String(a % 1000).padStart(3, '0'), xr, y, small, col, 'right', 600); T(g, sign + th, xr - small * 1.3, y, big, col, 'right', 600); }
    else T(g, sign + a, xr, y, small, col, 'right', 600);
  }
  function drawAltTape(g, d) {
    const x = 863, w = 67, y0 = 60, y1 = 440, mid = ADI.cy, ppf = 0.465;
    const Y = a => mid - (a - d.alt) * ppf;
    box(g, x, y0, w, y1 - y0, P_TAPE);
    clipRect(g, x, y0, w, y1 - y0);
    for (let a = Math.floor((d.alt - 500) / 100) * 100; a <= d.alt + 500; a += 100) {
      const y = Y(a); seg(g, x, y, x + 11, y, P_W, 1.6);
      if (a % 200 === 0) altText(g, a, x + w - 4, y + 6, 20, 16, P_W);
    }
    if (d.agl < 2500) {
      const gy = Y(d.alt - d.agl);
      if (gy < y1) {
        clipRect(g, x, gy, w, y1 - gy);
        for (let i = -y1; i < w + 40; i += 12) seg(g, x + i, y1, x + i + (y1 - gy), gy, P_AMB, 2);
        g.restore(); seg(g, x, gy, x + w, gy, P_AMB, 2);
      }
    }
    if (isFinite(d.selAlt)) {
      const y = clamp(Y(d.selAlt), y0, y1);
      poly(g, [[x + 1, y - 26], [x + 30, y - 26], [x + 30, y + 26], [x + 1, y + 26], [x + 1, y + 11], [x + 12, y], [x + 1, y - 11]], null, P_MAG, 2);
    }
    g.restore();
    box(g, 864, 23, 66, 25, '#000');
    if (isFinite(d.selAlt)) altText(g, d.selAlt, 925, 44, 24, 18, P_MAG);
    // readout window
    poly(g, [[882, mid], [892, mid - 9], [892, mid - 27], [958, mid - 27], [958, mid + 27], [892, mid + 27], [892, mid + 9]], '#000', P_W, 1.8);
    const a = Math.abs(d.alt), th = Math.floor(a / 1000);
    if (a < 10000) { clipRect(g, 896, mid - 11, 10, 22); for (let i = -30; i < 30; i += 6) seg(g, 896 + i, mid + 11, 918 + i, mid - 11, P_GRN, 2.2); g.restore(); }
    T(g, (d.alt < 0 ? '-' : '') + th, 920, mid + 10, 30, P_W, 'right', 600);
    T(g, Math.floor(a / 100) % 10, 931, mid + 9, 25, P_W, 'right', 600);
    const base = Math.floor(a / 20) * 20, frac = (a - base) / 20;
    clipRect(g, 932, mid - 26, 25, 52);
    for (let i = -2; i <= 2; i++) T(g, String((((base + i * 20) % 100) + 100) % 100).padStart(2, '0'), 955, mid + 7 - (i - frac) * 20, 20, P_W, 'right', 600);
    g.restore();
    T(g, 'STD', 896, 468, 22, P_GRN, 'center', 600);
    if (d.agl < 2500) { T(g, 'RADIO', 800, 436, 14, P_GRN, 'center', 600); T(g, Math.round(d.agl), 800, 456, 22, P_GRN, 'center', 600); }
  }

  function drawVSI(g, d) {
    const mid = ADI.cy;
    poly(g, [[952, 118], [978, 118], [995, 180], [995, 306], [978, 368], [952, 368], [952, 300], [965, 290], [965, 196], [952, 186]], P_TAPE);
    const Y = vs => {
      const m = Math.min(6000, Math.abs(vs));
      const px = m <= 1000 ? m / 1000 * 52 : m <= 2000 ? 52 + (m - 1000) / 1000 * 45 : 97 + (m - 2000) / 4000 * 24;
      return mid - Math.sign(vs) * px;
    };
    [[1000, '1'], [2000, '2'], [6000, '6']].forEach(([val, n]) => [1, -1].forEach(s => {
      const y = Y(s * val); T(g, n, 960, y + 5, 15, P_W, 'center', 600); seg(g, 966, y, 973, y, P_W, 1.5);
    }));
    [500, 1500].forEach(v => [1, -1].forEach(s => seg(g, 968, Y(s * v), 973, Y(s * v), P_W, 1.2)));
    seg(g, 966, mid, 980, mid, P_W, 2);
    if (isFinite(d.selVs) && d.vsLit && !d.flch) seg(g, 967, Y(d.selVs), 980, Y(d.selVs), P_MAG, 3);
    clipRect(g, 965, 118, 40, 250); seg(g, 1015, mid, 968, Y(d.vs), P_W, 2.5); g.restore();
    if (Math.abs(d.vs) >= 400) T(g, Math.round(Math.abs(d.vs) / 50) * 50, 975, d.vs > 0 ? 106 : 396, 18, P_W, 'center', 600);
  }

  // localizer / glideslope scales, shown only with LOC or APP selected on the MCP
  function drawILS(g, d) {
    if (!d.app && !d.loc) return;
    const v = V(), loc = fin(v.NAV1CourseDeviation), gs = fin(v.NAV1GlideSlopeDeviation);
    const dot = (x, y) => { g.strokeStyle = P_W; g.lineWidth = 1.8; g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.stroke(); };
    const dia = (x, y) => poly(g, [[x, y - 8], [x + 12, y], [x, y + 8], [x - 12, y]], null, P_MAG, 2.2);
    box(g, 597, 446, 200, 24, P_TAPE); [-80, -40, 40, 80].forEach(o => dot(697 + o, 458)); seg(g, 697, 448, 697, 468, P_W, 2);
    if (isFinite(loc)) dia(697 + clamp(loc / 2.5, -1.1, 1.1) * 80, 458);
    if (!d.app) return;
    box(g, 826, ADI.cy - 95, 26, 190, P_TAPE); [-72, -36, 36, 72].forEach(o => dot(839, ADI.cy + o)); seg(g, 829, ADI.cy, 849, ADI.cy, P_W, 2);
    if (isFinite(gs)) dia(839, ADI.cy - clamp(gs / 0.7, -1.1, 1.1) * 72);
  }
  
  /* ---------------- nav rose (compass labels every 30 deg, PFD only) ---------------- */
  function pfdWind() {
    const v = V(), w = (window.geofs && geofs.weather) || {}, ww = window.weather || {};
    return { dir: fin(v.windDirection, v.windDir, w.windDirection, w.windDir, ww.currentWindDirection),
             spd: fin(v.windSpeed, v.windKts, w.windSpeed, w.windVelocity, ww.currentWindSpeed) };
  }
  function drawNavRose(g, d) {
    const x0 = 347, y0 = 501, cx = 697, cy = 712, r = 184;
    const w = NS.wps || [], leg = activeLeg(d), next = w[leg];
    let range = S.pfdRange;
    if (!range) range = next ? (RANGES.find(k => k >= Math.max(10, distNm(NS.lat, NS.lon, next.lat, next.lon) * 1.15)) || 640) : 10;
    box(g, x0, y0, 700, REF_H - y0, '#080a14');
    clipRect(g, x0, y0, 700, REF_H - y0);
    const at = (rel, rad) => [cx + Math.sin(rel * D2R) * rad, cy - Math.cos(rel * D2R) * rad];
    const PR = (la, lo) => {
      const n = (la - NS.lat) * 60, e = (lo - NS.lon) * 60 * Math.cos(NS.lat * D2R), h = d.hdg * D2R, k = r / range;
      return [cx + (e * Math.cos(h) - n * Math.sin(h)) * k, cy - (e * Math.sin(h) + n * Math.cos(h)) * k];
    };
    // map layer
    g.save(); g.beginPath(); g.arc(cx, cy, r - 2, 0, Math.PI * 2); g.clip();
    if (S.showArpt) NS.aps.slice(0, 8).forEach(a => {
      const p = PR(a.lat, a.lon); g.strokeStyle = P_CYN; g.lineWidth = 1.8; g.beginPath(); g.arc(p[0], p[1], 8, 0, 7); g.stroke();
      T(g, a.id, p[0] + 11, p[1] + 5, 15, P_CYN);
    });
    if (S.pfdRoute && w.length) {
      g.strokeStyle = P_MAG; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy);
      for (let i = leg; i < w.length; i++) { const p = PR(w[i].lat, w[i].lon); g.lineTo(p[0], p[1]); }
      g.stroke();
      if (leg > 0) { const a = PR(w[leg - 1].lat, w[leg - 1].lon), b = PR(w[leg].lat, w[leg].lon); g.setLineDash([3, 6]); seg(g, a[0], a[1], b[0], b[1], P_W, 1.2); g.setLineDash([]); }
    }
    if (S.pfdWpt) for (let i = Math.max(0, leg - 1); i < w.length && i < leg + 25; i++) {
      const p = PR(w[i].lat, w[i].lon), col = i === leg ? P_MAG : P_W, s = 9;
      poly(g, [[p[0], p[1] - s], [p[0] + 2.5, p[1] - 2.5], [p[0] + s, p[1]], [p[0] + 2.5, p[1] + 2.5], [p[0], p[1] + s], [p[0] - 2.5, p[1] + 2.5], [p[0] - s, p[1]], [p[0] - 2.5, p[1] - 2.5]], null, col, 1.5);
      T(g, wpName(w[i]), p[0] + 11, p[1] + 15, 15, col);
    }
    g.restore();
    // disconnected ticks, labels on the 30 degree compass points
    for (let a = 0; a < 360; a += 5) {
      const rel = angDiff(a, d.hdg); if (Math.abs(rel) > 90) continue;
      const p = at(rel, r), q = at(rel, r - (a % 10 === 0 ? 15 : 8)); seg(g, p[0], p[1], q[0], q[1], P_W, 1.8);
      if (a % 30 === 0) { const t = at(rel, r - 30); g.save(); g.translate(t[0], t[1]); g.rotate(rel * D2R); T(g, a / 10, 0, 6, 18, P_W, 'center'); g.restore(); }
    }
    seg(g, cx, cy - 4, cx, cy - r, P_W, 1.6); seg(g, cx - 7, cy - r / 2, cx + 7, cy - r / 2, P_W, 1.6);
    T(g, range / 2, cx - 11, cy - r / 2 + 6, 18, P_W, 'right');
    if (isFinite(d.selHdg)) {
      const rel = angDiff(d.selHdg, d.hdg);
      g.save(); g.translate(cx, cy); g.rotate(rel * D2R);
      g.setLineDash([11, 13]); seg(g, 0, -10, 0, -r, P_MAG, 1.6); g.setLineDash([]);
      poly(g, [[-13, -r - 1], [-13, -r - 13], [-7, -r - 13], [0, -r - 2], [7, -r - 13], [13, -r - 13], [13, -r - 1]], null, P_MAG, 2);
      g.restore();
    }
    const tr = angDiff(NS.trk, d.hdg);
    if (NS.gs > 30 && Math.abs(tr) < 90) { const p = at(tr, r - 46), q = at(tr, r - 62); seg(g, p[0], p[1], q[0], q[1], P_GRN, 3); }
    poly(g, [[cx, cy - r - 2], [cx - 9, cy - r - 18], [cx + 9, cy - r - 18]], null, P_W, 1.8);
    poly(g, [[cx, cy - 10], [cx - 16, cy + 30], [cx + 16, cy + 30]], null, P_W, 2);
    // readouts
    T(g, 'GS', 355, 525, 15, P_W); T(g, Math.round(NS.gs), 387, 525, 21, P_W, 'left', 600);
    T(g, 'TAS', 440, 525, 15, P_W); T(g, Math.round(d.tas), 478, 525, 21, P_W, 'left', 600);
    const wind = pfdWind();
    if (isFinite(wind.dir) && isFinite(wind.spd)) {
      T(g, pad3(wind.dir) + '°/' + Math.round(wind.spd), 355, 549, 18, P_W);
      g.save(); g.translate(368, 573); g.rotate((wind.dir + 180 - d.hdg) * D2R);
      seg(g, 0, 14, 0, -14, P_W, 1.8); poly(g, [[0, -16], [-5, -7], [5, -7]], P_W); g.restore();
    } else T(g, '---°/--', 355, 549, 18, P_W);
    if (next) {
      const dist = distNm(NS.lat, NS.lon, next.lat, next.lon), gs = NS.gs > 30 ? NS.gs : 0;
      T(g, wpName(next), 1038, 524, 21, P_MAG, 'right', 600);
      T(g, gs ? zulu(Date.now() + dist / gs * 3600e3) : '----.-z', 1038, 544, 19, P_W, 'right');
      T(g, dist.toFixed(1) + 'NM', 1038, 563, 19, P_W, 'right');
      let total = dist; for (let i = leg + 1; i < w.length; i++) total += distNm(w[i - 1].lat, w[i - 1].lon, w[i].lat, w[i].lon);
      if (w.length - 1 > leg) {
        T(g, 'DEST ' + wpName(w[w.length - 1]), 1038, 736, 16, P_CYN, 'right', 600);
        T(g, (gs ? zulu(Date.now() + total / gs * 3600e3) : '----.-z') + '  ' + Math.round(total) + 'NM', 1038, 755, 16, P_W, 'right');
      }
    } else T(g, 'NO FLIGHT PLAN', 1038, 524, 16, P_W, 'right');
    T(g, 'SEL HDG', 640, 777, 15, P_MAG, 'right'); T(g, isFinite(d.selHdg) ? pad3(d.selHdg) : '---', 646, 777, 19, P_MAG, 'left', 600);
    T(g, 'MAG', 730, 777, 17, P_GRN, 'left', 600);
    g.restore();
  }

  /* ---------------- AUX column ---------------- */
  const engineClock = { startedAt: 0 }, chrono = { startedAt: 0, held: 0, airborne: false };
  function elapsedEngineTime() {
    if (!V().enginesOn) { engineClock.startedAt = 0; return 0; }
    if (!engineClock.startedAt) engineClock.startedAt = Date.now();
    return Math.floor((Date.now() - engineClock.startedAt) / 1000);
  }
  // chronometer: starts at liftoff, holds the flight time after landing
  function chronoTime() {
    const air = !(AC() || {}).groundContact;
    if (air && !chrono.airborne) chrono.startedAt = Date.now();
    if (!air && chrono.airborne) chrono.held = Math.floor((Date.now() - chrono.startedAt) / 1000);
    chrono.airborne = air;
    return air ? Math.floor((Date.now() - chrono.startedAt) / 1000) : chrono.held;
  }
  const two = x => String(x).padStart(2, '0');
  function drawAux(g) {
    const GREY = '#55585b', EDGE = '#8d949c';
    box(g, 0, 0, 343, 146, GREY); seg(g, 0, 147.5, 343, 147.5, EDGE, 3);
    [['FLT', S.flightNo || '------', true], ['MIC', 'FLT'], ['XPDR', S.squawk || '----'], ['SELCAL', S.selcal || '--\u2013--'],
     ['TAIL', S.registration || '------', true]].forEach(([k, val, dot], i) => {
      const y = 25 + i * 26.5;
      T(g, k, 8, y, 15, P_CYN);
      if (dot) { g.fillStyle = P_CYN; g.beginPath(); g.arc(45, y - 5, 2.5, 0, 7); g.fill(); }
      T(g, String(val).slice(0, 13), 75, y, i ? 20 : 25, P_W, 'left', 600);
    });
    const c = chronoTime(), cx = 276, cy = 56, r = 53;
    g.strokeStyle = P_W; g.lineWidth = 1.6; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6, inner = r - (i % 3 ? 7 : 11);
      seg(g, cx + Math.sin(a) * inner, cy - Math.cos(a) * inner, cx + Math.sin(a) * r, cy - Math.cos(a) * r, P_W, 2);
    }
    const hand = (c % 60) * Math.PI / 30;
    seg(g, cx, cy, cx + Math.sin(hand) * 44, cy - Math.cos(hand) * 44, P_W, 4);
    g.fillStyle = GREY; g.strokeStyle = P_W; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, 4, 0, 7); g.fill(); g.stroke();
    T(g, two(Math.floor(c / 3600)) + ':' + two(Math.floor(c % 3600 / 60)) + ':' + two(c % 60), cx, 132, 20, P_W, 'center', 600);

    box(g, 0, 149, 343, 42, GREY); seg(g, 0, 192.5, 343, 192.5, EDGE, 3);
    const n = new Date(), sec = elapsedEngineTime();
    const date = two(n.getUTCDate()) + ' ' + ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][n.getUTCMonth()] + ' ' + String(n.getUTCFullYear()).slice(-2);
    [['UTC TIME', two(n.getUTCHours()) + ':' + two(n.getUTCMinutes()) + ':' + two(n.getUTCSeconds()) + 'z', 53],
     ['DATE', date, 170], ['ELAPSED TIME', two(Math.floor(sec / 3600)) + ':' + two(Math.floor(sec % 3600 / 60)), 276]].forEach(([k, val, x]) => {
      T(g, k, x, 164, 14, P_CYN, 'center'); T(g, val, x, 185, 19, P_W, 'center', 600);
    });
    // extra strip, only once departure or ETA has been entered
    if (S.departure || S.etaZulu) {
      box(g, 0, 194, 343, 42, GREY); seg(g, 0, 237.5, 343, 237.5, EDGE, 3);
      [['DEPARTURE', S.departure || '----', 85], ['ETA', S.etaZulu || '--:--z', 255]].forEach(([k, val, x]) => {
        T(g, k, x, 209, 14, P_CYN, 'center'); T(g, val, x, 230, 19, P_W, 'center', 600);
      });
    }
  }

  function drawPFD(g, LW, LH) {
    try { updateNS(); } catch (e) {}
    const d = pfdData(), G = guidance(d);
    g.fillStyle = '#05060a'; g.fillRect(0, 0, LW, LH);
    g.save(); g.scale(LW / REF_W, LH / REF_H);
    drawAttitude(g, d);
    drawSpeedTape(g, d);
    drawAltTape(g, d);
    drawVSI(g, d);
    drawILS(g, d);
    drawFD(g, d, G);
    drawAircraftSymbol(g);
    drawFMA(g, d, G);
    drawNavRose(g, d);
    drawAux(g);
    seg(g, 345, 0, 345, REF_H, '#8d949c', 3); seg(g, 345, 500.5, REF_W, 500.5, '#8d949c', 2);
    g.restore();
  }
  function paintPFD(renderer) {
    const api = renderer && renderer.canvasAPI;
    if (!api || !api.canvas || !api.context) return false;
    const ctx = api.context, W = api.canvas.width, H = api.canvas.height;
    const LH = 1000, LW = Math.round(960 * S.pfdW / S.pfdH * S.pfdAspect);
    const img = offscreen('pfd', W, H, LW, LH, g => drawPFD(g, LW, LH));
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(img, 0, 0); ctx.restore();
    return true;
  }

  // widens the model's own PFD quad so the picture fills the black glass
  function applyPfdFit(ac) {
    const on = S.pfdMode === 'replace';
    for (const [, part] of pfdParts(ac)) {
      const o = part.object3d;
      if (!o || !part.position) continue;
      if (!part.__g787base) part.__g787base = { pos: part.position.slice(), scale: (part.scale || [1, 1, 1]).slice() };
      const b = part.__g787base;
      const sc = on ? [b.scale[0] * S.pfdW, b.scale[1], b.scale[2] * S.pfdH] : b.scale.slice();
      const pos = on ? [b.pos[0] + S.pfdDX, b.pos[1], b.pos[2] + S.pfdDZ] : b.pos.slice();
      const key = sc.join() + '|' + pos.join();
      if (part.__g787key === key) continue;
      try {
        part.position = pos; o.setInitialPosition(pos);
        part.scale = sc; part.originalScale = sc.slice(); o.setInitialScale(sc); o.setScale(sc);
        if (typeof ac.placePart === 'function') ac.placePart(part);
        part.__g787key = key;
      } catch (e) { if (!S.ferr) { S.ferr = 1; console.warn('[G787] PFD fit failed', e); } }
    }
  }

  const rendererNameOf = part => {
    try { return (part.renderer && part.renderer.name) || (part.rendererInstance && part.rendererInstance.definition && part.rendererInstance.definition.name) || null; } catch (e) { return null; }
  };
  function pfdParts(ac) {
    const out = [];
    const parts = (ac && ac.parts) || {};
    for (const name of Object.keys(parts)) {
      const part = parts[name];
      if (!part || name.indexOf('g787') === 0) continue;
      const rn = rendererNameOf(part);
      if (!rn) continue;
      if (CFG.pfdMatch.test(name) || CFG.pfdMatch.test(rn) || CFG.pfdMatch.test(String(part.include || '')) || state.manualPfd.indexOf(name) >= 0) out.push([name, part]);
    }
    return out;
  }
  const hooked = {};
  function hookPfdRenderers(ac) {
    const reg = window.instruments && window.instruments.renderers;
    if (!reg) return 0;
    let n = 0;
    for (const pair of pfdParts(ac)) {
      const part = pair[1], rn = rendererNameOf(part), orig = reg[rn];
      if (typeof orig !== 'function') continue;
      if (orig.__g787) { hooked[rn] = true; n++; continue; }
      const wrapper = function (r) {
        const is = aircraftIs787();
        if (is && S.pfdMode === 'replace') { try { if (paintPFD(r)) return; } catch (e) { if (!S.perr) { S.perr = 1; console.error('[G787] PFD failed', e); } } }
        const res = orig.apply(this, arguments);
        if (is && S.pfdMode === 'altimeter') { try { paintAltimeter(r); } catch (e) {} }
        return res;
      };
      wrapper.__g787 = true; wrapper.__orig = orig;
      reg[rn] = wrapper;
      const inst = part.rendererInstance;
      if (inst) for (const k of Object.keys(inst)) if (inst[k] === orig) inst[k] = wrapper;
      hooked[rn] = true; n++;
    }
    return n;
  }

  /* ================================================================== *
   * (B) NEW SCREENS: real glass-panel parts
   * ================================================================== */
  const slots = Object.keys(SLOT_DEFS).map(id => ({
    id, def: SLOT_DEFS[id], partName: 'g787Screen_' + id, includeKey: 'g787-include-' + id, rendererName: 'g787Renderer_' + id, cfg: null
  }));
  const contentOf = s => state.content[s.id] || s.def.content;

  function ensureRenderer(s) {
    window.instruments = window.instruments || {};
    window.instruments.renderers = window.instruments.renderers || {};
    if (window.instruments.renderers[s.rendererName]) return;
    window.instruments.renderers[s.rendererName] = function (r) {
      const api = r.canvasAPI, cv = api.canvas, cx = api.context;
      if (!aircraftIs787()) return;
      api.clear('#000000');
      cx.save(); cx.setTransform(1, 0, 0, 1, 0, 0);
      cx.drawImage(shot(contentOf(s), cv.width, cv.height), 0, 0);
      cx.restore();
    };
  }
  function findTemplate(ac) {
    const inc = (window.geofs && geofs.includes) || {};
    for (const pair of pfdParts(ac)) {
      const key = pair[1].include || (pair[1].definition && pair[1].definition.include);
      if (key && inc[key]) return inc[key];
    }
    return null;
  }
  function ensureInclude(s, ac) {
    window.geofs.includes = window.geofs.includes || {};
    if (geofs.includes[s.includeKey]) return;
    const tpl = CFG.preferNativeTemplate ? findTemplate(ac) : null;
    let item;
    if (tpl) item = JSON.parse(JSON.stringify(Array.isArray(tpl) ? tpl[0] : tpl));
    else item = {
      model: { url: CFG.fallbackModelUrl, shader: { name: 'generic', textures: { diffuse: '' } }, translucent: false, opaque: true },
      safeTransparency: false, shadows: 'SHADOWS_NONE'
    };
    item.renderer = Object.assign({}, item.renderer, { name: s.rendererName, width: CFG.texSize, height: CFG.texSize, enableTransparency: false, images: {} });
    item.animations = [{ type: 'render', value: 'geofsTime' }];
    if (item.model && item.model.url) item.model.url += (item.model.url.indexOf('?') < 0 ? '?' : '&') + 'g787=' + s.id;
    geofs.includes[s.includeKey] = [item];
    s.usedTemplate = !!tpl;
  }
  function bootstrap(ac, s) {
    const pf = pfdParts(ac).filter(p => p[1].position && p[1].position.length >= 3);
    if (!pf.length) return null;
    pf.sort((a, b) => a[1].position[0] - b[1].position[0]);
    const Lp = pf[0][1], Rp = pf[pf.length - 1][1];
    const basePos = p => (p.__g787base ? p.__g787base.pos : p.position);
    const pL = basePos(Lp);
    const sameParent = pf.length > 1 && Rp.parent === Lp.parent;
    const pR = sameParent ? basePos(Rp) : [pL[0] + 0.9, pL[1], pL[2]];
    const pos = [0, 1, 2].map(i => pL[i] + s.def.t * (pR[i] - pL[i]));
    const D = Math.hypot(pR[0] - pL[0], pR[1] - pL[1], pR[2] - pL[2]);
    pos[2] += s.def.dz * D;
    const rot = (Lp.rotation || [0, 0, 0]).map(r => r / D2R);
    const sc = (Lp.__g787base ? Lp.__g787base.scale : Lp.scale) || [1, 1, 1];
    return { parent: Lp.parent || 'root', position: pos.map(r4), rotation: rot.map(r4), scale: [r4(sc[0] * s.def.kx), r4(sc[1]), r4(sc[2] * s.def.kz)] };
  }
  function effScale(s, c) { const m = state.sizeMul[s.id] || 1; return [c.scale[0] * m, c.scale[1], c.scale[2] * m]; }
  function removePart(ac, name) {
    const part = ac.parts && ac.parts[name];
    if (!part) return;
    try {
      const parent = part.object3d.getParent();
      if (parent && parent._children) { const i = parent._children.indexOf(part.object3d); if (i >= 0) parent._children.splice(i, 1); }
      part.object3d.destroy();
      if (part.rendererInstance && part.rendererInstance.destroy) part.rendererInstance.destroy();
      if (part['3dmodel'] && part['3dmodel'].destroy) part['3dmodel'].destroy();
    } catch (e) {}
    delete ac.parts[name];
  }
  function ensureScreen(ac, s) {
    if (!state.enabled[s.id]) { if (ac.parts[s.partName]) removePart(ac, s.partName); return false; }
    let cfg = state.slots[s.id];
    if (cfg && cfg.parent !== 'root' && !ac.parts[cfg.parent]) cfg = null;
    if (!cfg) cfg = bootstrap(ac, s);
    if (!cfg) return false;
    s.cfg = cfg;
    ensureRenderer(s); ensureInclude(s, ac);
    if (!ac.parts[s.partName]) {
      ac.addParts([{ name: s.partName, include: s.includeKey, parent: cfg.parent, position: cfg.position.slice(), rotation: cfg.rotation.slice(), scale: effScale(s, cfg), shadows: 'SHADOWS_NONE' }]);
    }
    return !!ac.parts[s.partName];
  }
  function applyTransform(ac, s) {
    const part = ac.parts[s.partName];
    if (!part || !part.object3d) return false;
    const o = part.object3d, c = s.cfg, sc = effScale(s, c);
    try {
      part.position = c.position.slice(); o.setInitialPosition(part.position);
      part.rotation = toRad(c.rotation); o.setInitialRotation(part.rotation);
      part.scale = sc.slice(); part.originalScale = sc.slice(); o.setInitialScale(part.scale); o.setScale(part.scale);
      if (typeof ac.placePart === 'function') ac.placePart(part);
      return true;
    } catch (e) { removePart(ac, s.partName); return false; }
  }

  let lastAc = null;
  function tick() {
    const ac = AC();
    if (!ac || !ac.parts) return;
    if (ac !== lastAc) { lastAc = ac; }
    if (!aircraftIs787()) return;
    hookPfdRenderers(ac);
    applyPfdFit(ac);
    if (inCockpit()) slots.forEach(s => { try { ensureScreen(ac, s); } catch (e) {} });
  }

  /* ================================================================== *
   * COCKPIT GLOW / DIM / HALO / EXCLUSION ZONES  (from the 777 add-on)
   * ================================================================== */
  const GLSL_COMMON =
    'vec3 b7Tint(vec3 d, float lum) {\n' +
    '  float mx = max(d.r, max(d.g, d.b)), sat = mx - min(d.r, min(d.g, d.b));\n' +
    '  vec3 core = mix(u_c, vec3(1.0, 1.0, 0.82), 0.5);\n' +
    '  vec3 col = mix(u_c, core, smoothstep(0.65, 1.0, lum));\n' +
    '  return mix(col, d / max(mx, 0.001), smoothstep(0.3, 0.6, sat) * 0.7);\n' +
    '}\n';
  const GLSL_ALL = GLSL_COMMON +
    'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {\n' +
    '  float lum = dot(material.diffuse, vec3(0.3, 0.59, 0.11));\n' +
    '  float m = smoothstep(u_t, u_t + 0.20, lum);\n' +
    '  material.emissive += b7Tint(material.diffuse, lum) * (0.35 + 0.45 * lum) * m * u_i;\n' +
    '  material.diffuse *= (1.0 - u_d);\n' +
    '  material.specular *= (1.0 - u_d);\n' +
    '}';
  const GLSL_EDGE = GLSL_COMMON +
    'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {\n' +
    '  float lum0 = dot(material.diffuse, vec3(0.3, 0.59, 0.11));\n' +
    '  float fw = fwidth(lum0);\n' +
    '  float lum = clamp(lum0 + u_w * fw * 3.0, 0.0, 1.0);\n' +
    '  float detail = smoothstep(u_e, u_e * 4.0, fw);\n' +
    '  float m = smoothstep(u_t, u_t + 0.20, lum) * mix(u_f, 1.0, max(detail, smoothstep(0.86, 0.97, lum)));\n' +
    '  material.emissive += b7Tint(material.diffuse, lum) * (0.35 + 0.45 * lum) * m * u_i;\n' +
    '  material.diffuse *= (1.0 - u_d);\n' +
    '  material.specular *= (1.0 - u_d);\n' +
    '}';
  const GLOW = { lime: [0.70, 1.0, 0.12], amber: [1.0, 0.5, 0.1], green: [0.4, 1.0, 0.5], white: [1.0, 0.95, 0.85] };
  const ZMAX = 16;
  let ZN = [];
  try { ZN = (JSON.parse(localStorage.getItem(CFG.zoneKey) || '[]') || []).filter(z => Array.isArray(z) && z.length === 4 && z.every(isFinite)).slice(0, ZMAX); } catch (e) { ZN = []; }
  const saveZones = () => { try { localStorage.setItem(CFG.zoneKey, JSON.stringify(ZN)); } catch (e) {} };
  const GLSL_ZONES =
    'float b7Zone(vec3 p, vec4 z) {\n  if (z.w <= 0.0) return 0.0;\n  return 1.0 - smoothstep(z.w * 0.85, z.w, distance(p, z.xyz));\n}\n' +
    'float b7Excl(vec3 pEC) {\n  vec3 p = (u_e2l * vec4(pEC, 1.0)).xyz;\n  float k = 0.0;\n' +
    Array.from({ length: ZMAX }, (_, i) => '  k = max(k, b7Zone(p, u_z' + i + '));\n').join('') + '  return k;\n}\n';
  const zonify = g => g.replace(GLSL_COMMON, GLSL_COMMON + GLSL_ZONES)
    .replace('  material.emissive += ', '  float ex = b7Excl(fsInput.attributes.positionEC), keep = 1.0 - ex;\n  material.emissive += ')
    .replace('* m * u_i;', '* m * u_i * keep;')
    .replace('(1.0 - u_d);\n  material.specular *= (1.0 - u_d);', '(1.0 - u_d * keep);\n  material.specular *= (1.0 - u_d * keep);')
    .replace(/\}\s*$/, '  material.emissive += vec3(1.0, 0.0, 0.8) * ex * 0.4 * u_zs;\n}');
  let glowList = [], glowNames = null;
  function derivSupported() { try { const c = geofs.api.viewer.scene.context; return !!(c.webgl2 || c.standardDerivatives); } catch (e) { return false; } }
  function cockpitModels() {
    const inst = geofs.aircraft.instance, out = [];
    Object.keys(inst.parts || {}).forEach(k => {
      const p = inst.parts[k], m = p && p['3dmodel'] && p['3dmodel']._model;
      if (!m || !('customShader' in m)) return;
      const hit = glowNames ? glowNames.indexOf(k) !== -1 : (/cockpit|interior|ovhd|overhead|pedestal|panel|mcp|glare|ovh|roof|dash|instrument|console|flight.?deck|fcu|autopilot|cdu|quadrant/i.test(k) && !/glass|screen|pfd|nd|ecam|g787/i.test(k));
      if (hit) out.push({ name: k, m });
    });
    return out;
  }
  function sunUp() {
    try {
      const v = geofs.api.viewer, jd = v.clock.currentTime;
      const mtx = Cesium.Transforms.computeIcrfToFixedMatrix(jd) || Cesium.Transforms.computeTemeToPseudoFixedMatrix(jd);
      const sun = Cesium.Matrix3.multiplyByVector(mtx, Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd), new Cesium.Cartesian3());
      return Cesium.Cartesian3.dot(Cesium.Cartesian3.normalize(sun, sun), Cesium.Cartesian3.normalize(v.camera.positionWC, new Cesium.Cartesian3()));
    } catch (e) { return null; }
  }
  function cockpitDim() {
    let d = S.dim;
    if (S.dimNight) { const el = sunUp(); if (el !== null) d *= clamp((0.1 - el) / 0.25, 0, 1); }
    S.dimNow = d;
    return d;
  }
  function applyGlow() {
    if (!window.Cesium || !Cesium.CustomShader) return 0;
    const edge = S.legends && derivSupported(), zon = ZN.length > 0, dimNow = cockpitDim();
    const key = (edge ? 'edge' : 'all') + (zon ? 'Z' : '') + '6';
    let n = 0;
    glowList = [];
    cockpitModels().forEach(({ m }) => {
      glowList.push(m);
      try {
        if ((S.glow || dimNow > 0.001) && aircraftIs787()) {
          if (!m.__b787shader || m.__b787key !== key) {
            const U = Cesium.UniformType;
            const uni = { u_i: { type: U.FLOAT, value: S.glowI }, u_t: { type: U.FLOAT, value: S.cut }, u_e: { type: U.FLOAT, value: S.sens },
                          u_f: { type: U.FLOAT, value: 0.0 }, u_w: { type: U.FLOAT, value: S.thick }, u_d: { type: U.FLOAT, value: dimNow }, u_c: { type: U.VEC3, value: new Cesium.Cartesian3(...GLOW[S.glowColor]) } };
            if (zon) {
              uni.u_zs = { type: U.FLOAT, value: 0 };
              uni.u_e2l = { type: U.MAT4, value: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY) };
              for (let i = 0; i < ZMAX; i++) uni['u_z' + i] = { type: U.VEC4, value: new Cesium.Cartesian4(1e6, 1e6, 1e6, 0) };
            }
            const txt = edge ? GLSL_EDGE : GLSL_ALL;
            m.__b787shader = new Cesium.CustomShader({ uniforms: uni, fragmentShaderText: zon ? zonify(txt) : txt });
            m.__b787key = key;
          }
          const sh = m.__b787shader;
          sh.setUniform('u_i', S.glow ? S.glowI : 0); sh.setUniform('u_d', dimNow); sh.setUniform('u_e', S.sens); sh.setUniform('u_t', S.cut); sh.setUniform('u_w', S.thick);
          sh.setUniform('u_c', new Cesium.Cartesian3(...(GLOW[S.glowColor] || GLOW.lime)));
          if (zon) {
            sh.setUniform('u_zs', S.zshow ? 1 : 0);
            for (let i = 0; i < ZMAX; i++) { const z = ZN[i] || [1e6, 1e6, 1e6, 0]; sh.setUniform('u_z' + i, new Cesium.Cartesian4(z[0], z[1], z[2], z[3])); }
          }
          if (m.customShader !== sh) m.customShader = sh;
          n++;
        } else if (m.__b787shader && m.customShader === m.__b787shader) m.customShader = undefined;
      } catch (e) { if (!S.gerr) { S.gerr = 1; console.error('[G787] glow failed', e); } }
    });
    S.glowN = n;
    return n;
  }
  let zonesHooked = false;
  function hookZones() {
    if (zonesHooked) return;
    try {
      const v = geofs.api.viewer, inv = new Cesium.Matrix4(), e2l = new Cesium.Matrix4();
      v.scene.preRender.addEventListener(() => {
        if (!ZN.length) return;
        glowList.forEach(m => {
          const sh = m.__b787shader;
          if (!sh || !m.__b787key || m.__b787key.indexOf('Z') < 0) return;
          Cesium.Matrix4.inverse(m.modelMatrix, inv); Cesium.Matrix4.multiply(inv, v.camera.inverseViewMatrix, e2l); sh.setUniform('u_e2l', e2l);
        });
      });
      zonesHooked = true;
    } catch (e) {}
  }
  function crosshairLocal(m) {
    const v = geofs.api.viewer, sc = v.scene, cam = v.camera;
    let w = null, hit = false;
    try { if (sc.pickPositionSupported) { const cv = sc.canvas; w = sc.pickPosition(new Cesium.Cartesian2(cv.clientWidth / 2, cv.clientHeight / 2)); hit = !!w; } } catch (e) { w = null; }
    if (hit && Cesium.Cartesian3.distance(w, cam.positionWC) > 4) return { far: true };
    if (!w) w = Cesium.Cartesian3.add(cam.positionWC, Cesium.Cartesian3.multiplyByScalar(cam.directionWC, S.zd, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    return { p: Cesium.Matrix4.multiplyByPoint(Cesium.Matrix4.inverse(m.modelMatrix, new Cesium.Matrix4()), w, new Cesium.Cartesian3()), hit };
  }
  function zoneUi() { try { if (panel) panel.querySelector('#g7zs').checked = !!S.zshow; } catch (e) {} }
  function addZone() {
    const m = glowList[0];
    if (!m) { S.zmsg = 'no cockpit model'; return null; }
    if (ZN.length >= ZMAX) { S.zmsg = 'max ' + ZMAX + ' zones'; return null; }
    const c = crosshairLocal(m);
    if (c.far) { S.zmsg = 'aim at the seat / headset (centre of screen)'; return null; }
    const sc = Cesium.Matrix4.getScale(m.modelMatrix, new Cesium.Cartesian3()).x || 1;
    ZN.push([c.p.x, c.p.y, c.p.z, S.zr / sc]);
    saveZones(); S.zshow = true; zoneUi(); S.zmsg = 'added #' + ZN.length + (c.hit ? '' : ' (no depth pick: placed ' + S.zd + ' m ahead)');
    applyGlow(); status();
    return ZN[ZN.length - 1];
  }
  function scaleLast(f) {
    const z = ZN[ZN.length - 1];
    if (!z) { S.zmsg = 'no zone yet'; status(); return; }
    z[3] *= f; saveZones(); S.zshow = true; zoneUi(); S.zmsg = 'zone #' + ZN.length + ' radius ' + z[3].toFixed(2); applyGlow(); status();
  }
  function undoZone() { ZN.pop(); saveZones(); S.zmsg = 'removed, ' + ZN.length + ' left'; applyGlow(); status(); }
  function clearZones() { ZN.length = 0; saveZones(); S.zshow = false; zoneUi(); S.zmsg = 'cleared'; applyGlow(); status(); }

  let haloPrev = null;
  function haloTune() {
    try { const b = geofs.api.viewer.scene.postProcessStages.bloom; if (b && S.haloOn) Object.assign(b.uniforms, { sigma: 3.0 + S.thick * 1.5, delta: 1.0 + S.thick * 0.4 }); } catch (e) {}
  }
  function updateHalo() {
    try {
      const b = geofs.api.viewer.scene.postProcessStages.bloom;
      if (!b) return;
      const mode = geofs.camera && geofs.camera.currentModeName, cockpit = !mode || /cockpit/i.test(mode), el = sunUp();
      const want = S.halo && S.glow && aircraftIs787() && cockpit && el !== null && el < 0.05;
      if (want && !S.haloOn) {
        haloPrev = { en: b.enabled, u: Object.assign({}, b.uniforms) };
        Object.assign(b.uniforms, { contrast: 128, brightness: -0.28, delta: 1.0 + S.thick * 0.4, sigma: 3.0 + S.thick * 1.5, stepSize: 1.2, glowOnly: false });
        b.enabled = true; S.haloOn = true;
      } else if (!want && S.haloOn) {
        if (haloPrev) { Object.assign(b.uniforms, haloPrev.u); b.enabled = haloPrev.en; }
        S.haloOn = false;
      }
    } catch (e) {}
  }

  /* ================================================================== *
   * CUSTOMIZATION PANEL
   * ================================================================== */
  let panel = null, curSlot = slots[0];
  const pq = s => panel && panel.querySelector(s);

  function stepRange(d) {
    const i = RANGES.indexOf(S.range), j = clamp((i < 0 ? 2 : i) + d, 0, RANGES.length - 1);
    S.auto = false; S.range = RANGES[j]; NS.nearAt = 0; saveS(); syncPanel();
  }
  function setOpts(o) {
    o = o || {};
    if (o.range !== undefined) { if (o.range === 'auto' || !o.range) S.auto = true; else { S.auto = false; S.range = +o.range; } NS.nearAt = 0; }
    if (o.arpt !== undefined) S.showArpt = !!o.arpt;
    if (o.sta !== undefined) S.showSta = !!o.sta;
    if (o.wpt !== undefined) S.showWpt = !!o.wpt;
    if (o.mode) S.ndMode = o.mode === 'trk' ? 'trk' : 'hdg';
    saveS(); syncPanel();
  }
  function altNudge(which, dir) {
    const step = Number(pq('#g7step').value) || 0.005;
    if (!{ x: 1, y: 1, w: 1, h: 1 }[which]) return;
    CFG.altRect[which] = r4(clamp(CFG.altRect[which] + dir * step, 0, 1));
    state.altRect = Object.assign({}, CFG.altRect); save(); syncPanel();
  }
  function nudge(key, dir) {
    if (key[0] === 'a') return altNudge(key[1], dir);
    const ac = AC(); if (!ac || !curSlot.cfg) return;
    const step = Number(pq('#g7step').value), rstep = step * 100;
    const c = JSON.parse(JSON.stringify(curSlot.cfg));
    if (key[0] === 'p') c.position[+key[1]] = r4(c.position[+key[1]] + dir * step);
    if (key[0] === 'r') c.rotation[+key[1]] = r4(c.rotation[+key[1]] + dir * rstep);
    if (key[0] === 's') c.scale[+key[1]] = r4(c.scale[+key[1]] * (1 + dir * step * 10));
    curSlot.cfg = c; state.slots[curSlot.id] = c; save();
    applyTransform(ac, curSlot); syncPanel();
  }

  function status() {
    const el = pq('#g7st'); if (!el) return;
    const ac = AC();
    const att = slots.filter(s => ac && ac.parts && ac.parts[s.partName]).length;
    el.textContent = (aircraftIs787() ? '787 detected' : 'not a 787 (use Force)') + ' | screens ' + att + '/' + slots.filter(s => state.enabled[s.id]).length +
      ' | PFD hooks ' + Object.keys(hooked).length + ' | frames ' + S.painted + ' | range ' + (S.auto ? 'AUTO ' : '') + S.range +
      ' | navaids: ' + (S.navCount ? S.navCount + ' (' + S.navPath + ')' : 'not found') + ' | fuel mod: ' + (fuelData() ? 'ok' : 'not found') +
      ' | glow: ' + S.glowColor + ' on ' + S.glowN + ' part(s)' + (S.legends && derivSupported() ? ' legends only' : ' all bright') + (S.haloOn ? ' + halo' : '') +
      ' | dim ' + Math.round(S.dimNow * 100) + '% | zones ' + ZN.length + (S.zmsg ? ' (' + S.zmsg + ')' : '') + ' | font: ' + S.fontName;
  }
  function syncPanel() {
    if (!panel) return;
    const c = curSlot.cfg;
    pq('#g7info').textContent = c ? 'parent ' + c.parent + '\npos ' + c.position.join(', ') + '\nrot ' + c.rotation.join(', ') + '\nscale ' + c.scale.join(', ')
      : 'No transform yet (get into a 787 cockpit with PFD parts, or use g787.place())';
    pq('#g7en').checked = !!state.enabled[curSlot.id];
    pq('#g7cont').value = contentOf(curSlot);
    pq('#g7size').value = state.sizeMul[curSlot.id] || 1;
    const ar = CFG.altRect;
    pq('#g7alt').textContent = 'altimeter area  x ' + ar.x + '  y ' + ar.y + '  w ' + ar.w + '  h ' + ar.h;
    pq('#g7arpt').checked = S.showArpt; pq('#g7sta').checked = S.showSta; pq('#g7wpt').checked = S.showWpt;
    pq('#g7mode').value = S.ndMode; pq('#g7page').value = S.ndPage;
  }

  const sld = (id, label, min, max, step, title) => '<label class="g7r">' + label + '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '"' + (title ? ' title="' + title + '"' : '') + '></label>';
  const chk = (id, label, title) => '<label class="g7c"' + (title ? ' title="' + title + '"' : '') + '><input type="checkbox" id="' + id + '"> ' + label + '</label>';
  const nb = (label, key, dir) => '<button data-k="' + key + '" data-d="' + dir + '">' + label + '</button>';

  function buildPanel() {
    if (panel || !document.body) return;
    const st = document.createElement('style');
    st.textContent =
      '#g787panel{position:fixed;left:8px;top:8px;z-index:99999;width:268px;max-height:92vh;overflow:auto;background:rgba(10,14,18,.92);color:#dfe6ec;' +
      'font:11.5px/1.35 system-ui,Segoe UI,Arial,sans-serif;border:1px solid #2c3640;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.6);user-select:none}' +
      '#g787panel .g7h{display:flex;justify-content:space-between;align-items:center;padding:7px 10px;background:#161d24;border-bottom:1px solid #2c3640;border-radius:8px 8px 0 0;cursor:move;font-weight:700;letter-spacing:.08em}' +
      '#g787panel .g7h a{cursor:pointer;padding:0 6px;font-size:15px}' +
      '#g787panel #g7body{padding:6px 10px 10px}' +
      '#g787panel #g7st{color:#8fe3a0;font:10px/1.35 ui-monospace,Consolas,monospace;margin:2px 0 6px;word-break:break-word}' +
      '#g787panel details{border-top:1px solid #222c35;padding:4px 0}' +
      '#g787panel summary{cursor:pointer;font-weight:700;color:#7fd3ff;padding:2px 0;letter-spacing:.05em}' +
      '#g787panel .g7r{display:flex;justify-content:space-between;align-items:center;gap:6px;margin:2px 0}' +
      '#g787panel .g7r input[type=range]{width:120px}' +
      '#g787panel .g7c{display:inline-block;margin:2px 8px 2px 0}' +
      '#g787panel select,#g787panel input[type=text]{background:#0b1015;color:#dfe6ec;border:1px solid #33414d;border-radius:4px;padding:1px 3px;font:inherit}' +
      '#g787panel button{background:#202a33;color:#dfe6ec;border:1px solid #3a4856;border-radius:4px;padding:2px 7px;margin:1px;cursor:pointer;font:inherit}' +
      '#g787panel button:hover{background:#2b3844}' +
      '#g787panel pre{margin:4px 0;color:#aab7c4;white-space:pre-wrap;font:10px/1.3 ui-monospace,Consolas,monospace}' +
      '#g787panel .g7n{color:#8da0b2;margin:5px 0 1px}';
    document.head.appendChild(st);

    panel = document.createElement('div');
    panel.id = 'g787panel';
    panel.innerHTML =
      '<div class="g7h" id="g7drag"><span>787 GLASS</span><span><a id="g7min" title="collapse">–</a></span></div>' +
      '<div id="g7body"><div id="g7st"></div>' +

      '<details open><summary>Displays</summary>' +
        '<div class="g7r">Screen <select id="g7slot"></select> ' + chk('g7en', 'on') + '</div>' +
        '<div class="g7r">Shows <select id="g7cont"><option value="combined">ND + EICAS</option><option value="nd">ND only</option><option value="eicas">EICAS only</option></select></div>' +
        '<div class="g7r">ND up <select id="g7mode"><option value="hdg">HDG</option><option value="trk">TRK</option></select> ' +
        '<span><button id="g7rm">RNG−</button><button id="g7rp">RNG+</button><button id="g7ra">AUTO</button></span></div>' +
        '<div class="g7r">ND page <select id="g7page"><option value="map">MAP</option><option value="plan">PLAN</option></select> Trans alt <input type="text" id="g7ta" maxlength="5" style="width:50px"></div>' +
        '<div>' + chk('g7arpt', 'ARPT') + chk('g7sta', 'STA') + chk('g7wpt', 'WPT') + '</div>' +
        '<div class="g7r">Fuel units <button id="g7fu"></button></div>' +
        '<div class="g7n">Pilot displays (PFD)</div>' +
        '<div class="g7r">PFD <select id="g7pfd"><option value="replace">787 PFD (replace)</option><option value="altimeter">Original + new altimeter</option><option value="off">Original only</option></select></div>' +
        sld('g7pw', 'PFD width', 1, 1.8, 0.01, 'widen until the picture fills the black area') +
        sld('g7ph', 'PFD height', 0.8, 1.4, 0.01) +
        sld('g7px', 'PFD left / right', -0.15, 0.15, 0.002) +
        sld('g7pz', 'PFD down / up', -0.15, 0.15, 0.002) +
        sld('g7pasp', 'PFD shape trim', 0.7, 1.4, 0.01, 'adjust until circles look round') +
        '<div class="g7r">Nav map range <select id="g7prng"><option value="0">auto</option>' + RANGES.map(r => '<option value="' + r + '">' + r + ' NM</option>').join('') + '</select></div>' +
        '<div>' + chk('g7pfdroute', 'Flight path') + chk('g7pfdwpt', 'Waypoints') + chk('g7fd', 'Flight director') + '</div>' +
        '<div class="g7r">Pitch sense <select id="g7psg"><option value="auto">auto</option><option value="1">normal</option><option value="-1">inverted</option></select></div>' +
        '<div class="g7r">Bank sense <select id="g7rsg"><option value="auto">auto</option><option value="1">normal</option><option value="-1">inverted</option></select></div>' +
        '<div class="g7n">Flight information (grey panel)</div>' +
        [['g7flno', 'Flight no.', 10], ['g7squawk', 'Squawk', 4], ['g7selcal', 'SELCAL', 6], ['g7reg', 'Registration', 13], ['g7dep', 'Departure', 12], ['g7eta', 'ETA Zulu', 8]]
          .map(([id, l, n]) => '<div class="g7r">' + l + ' <input type="text" id="' + id + '" maxlength="' + n + '" style="width:130px"></div>').join('') +
        '<div class="g7r">V-speeds <span>V1 <input type="text" id="g7v1" maxlength="3" style="width:35px"> VR <input type="text" id="g7vr" maxlength="3" style="width:35px"> V2 <input type="text" id="g7v2" maxlength="3" style="width:35px"></span></div>' +
      '</details>' +

      '<details><summary>Look</summary>' +
        sld('g7lw', 'Screen lines', 1, 3, 0.1) + sld('g7tw', 'Text weight', 0, 2, 0.1) +
        '<div class="g7r">Font <input type="text" id="g7font" placeholder="e.g. Futura Condensed" style="width:130px"></div>' +
        '<div class="g7n">Fit / bezel</div>' +
        sld('g7ins', 'Bezel inset', 0, 40, 1, 'dark border drawn inside the glass') + sld('g7asp', 'Screen aspect', 1.0, 2.2, 0.01, 'width/height of the glass; match the real slot') +
      '</details>' +

      '<details><summary>Cockpit glow</summary>' +
        '<div class="g7r">' + chk('g7glow', 'Panel glow') + '<input type="range" id="g7gi" min="0" max="3" step="0.1" style="width:90px"></div>' +
        chk('g7halo', 'Halo (night, cockpit view)') +
        '<div class="g7r">Cockpit dim <input type="range" id="g7dim" min="0" max="0.9" step="0.05" style="width:80px"> ' + chk('g7dimn', 'night') + '</div>' +
        '<div class="g7r">Colour <select id="g7gc"><option value="lime">lime</option><option value="amber">amber</option><option value="green">green</option><option value="white">white</option></select></div>' +
        sld('g7th', 'Legend thickness', 0, 3, 0.1) + sld('g7cut', 'Surface cutoff', 0.3, 0.9, 0.025, 'raise if knobs still glow, lower if thin legends are missing') +
        '<div class="g7r">' + chk('g7leg', 'Legends only') + '<input type="range" id="g7se" min="0.005" max="0.12" step="0.005" style="width:90px" title="legend sensitivity"></div>' +
        chk('g7force', 'Force on any aircraft') +
      '</details>' +

      '<details><summary>Exclude seats / headsets</summary>' +
        '<div class="g7n">Aim the screen centre at one, then:</div>' +
        '<button id="g7za">Add</button><button id="g7zu">Undo</button><button id="g7zc">Clear</button> ' + chk('g7zs', 'show') +
        sld('g7zr', 'Zone size (m)', 0.1, 2, 0.05) + sld('g7zd', 'Pick distance (m)', 0.3, 3, 0.05) +
        '<button id="g7zb">Bigger</button><button id="g7zm">Smaller</button>' +
      '</details>' +

      '<details><summary>Placement</summary>' +
        '<div class="g7r">Step <select id="g7step"><option value="0.001">fine</option><option value="0.005" selected>medium</option><option value="0.02">coarse</option></select></div>' +
        sld('g7size', 'Size (this screen)', 0.8, 1.15, 0.005, 'shrink if the glass sticks out of the slot') +
        '<div class="g7n">Move (parent frame: x right, y forward, z up)</div>' +
        nb('X−', 'p0', -1) + nb('X+', 'p0', 1) + nb('Y−', 'p1', -1) + nb('Y+', 'p1', 1) + nb('Z−', 'p2', -1) + nb('Z+', 'p2', 1) +
        '<div class="g7n">Rotate (degrees)</div>' +
        nb('R0−', 'r0', -1) + nb('R0+', 'r0', 1) + nb('R1−', 'r1', -1) + nb('R1+', 'r1', 1) + nb('R2−', 'r2', -1) + nb('R2+', 'r2', 1) +
        '<div class="g7n">Stretch</div>' + nb('W−', 's0', -1) + nb('W+', 's0', 1) + nb('H−', 's2', -1) + nb('H+', 's2', 1) +
        '<div class="g7n">Altimeter area on the PFD (red outline)</div>' +
        nb('X−', 'ax', -1) + nb('X+', 'ax', 1) + nb('Y−', 'ay', -1) + nb('Y+', 'ay', 1) + nb('W−', 'aw', -1) + nb('W+', 'aw', 1) + nb('H−', 'ah', -1) + nb('H+', 'ah', 1) +
        '<div id="g7alt" class="g7n"></div><pre id="g7info"></pre>' +
        '<button id="g7reset">Reset this screen</button><button id="g7rebuild">Rebuild</button>' +
      '</details>' +

      '<details><summary>Tools</summary><button id="g7diag">Diag</button><button id="g7scan">Scan parts</button><button id="g7hide">Hide panel</button></details>' +
      '</div>';
    document.body.appendChild(panel);

    const sel = pq('#g7slot');
    slots.forEach(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.def.label; sel.appendChild(o); });
    sel.onchange = () => { curSlot = slots.find(s => s.id === sel.value); syncPanel(); };

    // collapse + drag
    const body = pq('#g7body'); let coll = false; try { coll = localStorage.getItem('g787-collapsed') === '1'; } catch (e) {}
    const setColl = c => { body.style.display = c ? 'none' : ''; pq('#g7min').textContent = c ? '+' : '–'; try { localStorage.setItem('g787-collapsed', c ? '1' : '0'); } catch (e) {} };
    setColl(coll);
    pq('#g7min').onclick = () => setColl(body.style.display !== 'none');
    let drag = null;
    pq('#g7drag').addEventListener('mousedown', e => { if (e.target.id === 'g7min') return; const r = panel.getBoundingClientRect(); drag = [e.clientX - r.left, e.clientY - r.top]; e.preventDefault(); });
    window.addEventListener('mouseup', () => { drag = null; });
    window.addEventListener('mousemove', e => { if (drag) { panel.style.left = (e.clientX - drag[0]) + 'px'; panel.style.top = (e.clientY - drag[1]) + 'px'; } });
    ['keydown', 'keyup', 'wheel'].forEach(t => panel.addEventListener(t, e => e.stopPropagation()));

    // values
    pq('#g7lw').value = S.lineMul; pq('#g7tw').value = S.tw; pq('#g7ins').value = S.inset; pq('#g7asp').value = S.aspect;
    pq('#g7glow').checked = S.glow; pq('#g7gi').value = S.glowI; pq('#g7halo').checked = S.halo; pq('#g7dim').value = S.dim; pq('#g7dimn').checked = S.dimNight;
    pq('#g7gc').value = S.glowColor; pq('#g7th').value = S.thick; pq('#g7cut').value = S.cut; pq('#g7leg').checked = S.legends; pq('#g7se').value = S.sens;
    pq('#g7zr').value = S.zr; pq('#g7zd').value = S.zd; pq('#g7force').checked = S.force; pq('#g7fu').textContent = S.fuelUnit.toUpperCase(); pq('#g7font').value = customFont; pq('#g7pfd').value = S.pfdMode; pq('#g7pasp').value = S.pfdAspect;
    const bind = (id, key, ev, conv) => {
      const el = pq(id), isChk = el.type === 'checkbox';
      el[isChk ? 'checked' : 'value'] = S[key];
      el.addEventListener(ev, () => { S[key] = isChk ? el.checked : conv(el.value); if (!isChk && el.type === 'text') el.value = S[key]; saveS(); });
    };
    [['#g7pw', 'pfdW'], ['#g7ph', 'pfdH'], ['#g7px', 'pfdDX'], ['#g7pz', 'pfdDZ']].forEach(([id, k]) => bind(id, k, 'input', parseFloat));
    bind('#g7prng', 'pfdRange', 'change', Number);
    bind('#g7ta', 'transAlt', 'change', v => { const n = parseInt(v, 10); return isFinite(n) && n > 0 ? n : 18000; });
    bind('#g7pfdroute', 'pfdRoute', 'change'); bind('#g7pfdwpt', 'pfdWpt', 'change'); bind('#g7fd', 'fdShow', 'change');
    bind('#g7psg', 'pitchSign', 'change', String); bind('#g7rsg', 'rollSign', 'change', String);
    const digits = v => v.replace(/\D/g, ''), upper = v => v.trim().toUpperCase();
    [['#g7flno', 'flightNo', upper], ['#g7squawk', 'squawk', digits], ['#g7selcal', 'selcal', upper], ['#g7reg', 'registration', upper],
     ['#g7dep', 'departure', upper], ['#g7eta', 'etaZulu', upper], ['#g7v1', 'v1', digits], ['#g7vr', 'vr', digits], ['#g7v2', 'v2', digits]]
      .forEach(([id, k, f]) => bind(id, k, 'change', f));

    // handlers
    const on = (id, ev, fn) => { pq(id).addEventListener(ev, fn); };
    on('#g7en', 'change', e => { state.enabled[curSlot.id] = e.target.checked; save(); tick(); });
    on('#g7cont', 'change', e => { state.content[curSlot.id] = e.target.value; save(); });
    on('#g7page', 'change', e => { S.ndPage = e.target.value; saveS(); });
    on('#g7mode', 'change', e => { S.ndMode = e.target.value; saveS(); });
    on('#g7rm', 'click', () => stepRange(-1)); on('#g7rp', 'click', () => stepRange(1));
    on('#g7ra', 'click', () => { S.auto = !S.auto; NS.nearAt = 0; saveS(); });
    on('#g7arpt', 'change', e => { S.showArpt = e.target.checked; saveS(); });
    on('#g7sta', 'change', e => { S.showSta = e.target.checked; saveS(); });
    on('#g7wpt', 'change', e => { S.showWpt = e.target.checked; saveS(); });
    on('#g7fu', 'click', e => { S.fuelUnit = S.fuelUnit === 'kg' ? 'lb' : 'kg'; e.target.textContent = S.fuelUnit.toUpperCase(); saveS(); });
    on('#g7pfd', 'change', e => { S.pfdMode = e.target.value; saveS(); });
    on('#g7pasp', 'input', e => { S.pfdAspect = parseFloat(e.target.value); saveS(); });
    on('#g7lw', 'input', e => { S.lineMul = parseFloat(e.target.value); saveS(); });
    on('#g7tw', 'input', e => { S.tw = parseFloat(e.target.value); saveS(); });
    on('#g7font', 'change', e => { customFont = e.target.value.trim(); try { localStorage.setItem('g787-font', customFont); } catch (x) {} pickFont(); status(); });
    on('#g7ins', 'input', e => { S.inset = parseFloat(e.target.value); saveS(); });
    on('#g7asp', 'input', e => { S.aspect = parseFloat(e.target.value); saveS(); });
    on('#g7glow', 'change', e => { S.glow = e.target.checked; saveS(); applyGlow(); });
    on('#g7gi', 'input', e => { S.glowI = parseFloat(e.target.value); saveS(); applyGlow(); });
    on('#g7halo', 'change', e => { S.halo = e.target.checked; saveS(); updateHalo(); });
    on('#g7dim', 'input', e => { S.dim = parseFloat(e.target.value); saveS(); applyGlow(); });
    on('#g7dimn', 'change', e => { S.dimNight = e.target.checked; saveS(); applyGlow(); });
    on('#g7gc', 'change', e => { S.glowColor = e.target.value; saveS(); applyGlow(); });
    on('#g7th', 'input', e => { S.thick = parseFloat(e.target.value); saveS(); applyGlow(); haloTune(); });
    on('#g7cut', 'input', e => { S.cut = parseFloat(e.target.value); saveS(); applyGlow(); });
    on('#g7leg', 'change', e => { S.legends = e.target.checked; saveS(); applyGlow(); });
    on('#g7se', 'input', e => { S.sens = parseFloat(e.target.value); saveS(); applyGlow(); });
    on('#g7force', 'change', e => { S.force = e.target.checked; applyGlow(); tick(); });
    on('#g7za', 'click', addZone); on('#g7zu', 'click', undoZone); on('#g7zc', 'click', clearZones);
    on('#g7zr', 'input', e => { S.zr = parseFloat(e.target.value); saveS(); });
    on('#g7zd', 'input', e => { S.zd = parseFloat(e.target.value); saveS(); });
    on('#g7zb', 'click', () => scaleLast(1.25)); on('#g7zm', 'click', () => scaleLast(0.8));
    on('#g7zs', 'change', e => { S.zshow = e.target.checked; applyGlow(); });
    on('#g7size', 'input', e => { state.sizeMul[curSlot.id] = parseFloat(e.target.value); save(); const ac = AC(); if (ac && curSlot.cfg) applyTransform(ac, curSlot); });
    panel.addEventListener('click', e => {
      const k = e.target.getAttribute && e.target.getAttribute('data-k');
      if (k) nudge(k, Number(e.target.getAttribute('data-d')));
    });
    on('#g7reset', 'click', () => { delete state.slots[curSlot.id]; delete state.sizeMul[curSlot.id]; const ac = AC(); if (ac) removePart(ac, curSlot.partName); curSlot.cfg = null; save(); tick(); syncPanel(); });
    on('#g7rebuild', 'click', () => api.rebuild());
    on('#g7diag', 'click', diag);
    on('#g7scan', 'click', () => api.scan());
    on('#g7hide', 'click', () => { panel.style.display = 'none'; });
    CFG.altGuide = false;
    syncPanel(); status();
  }
  const togglePanel = () => { if (!panel) buildPanel(); else panel.style.display = panel.style.display === 'none' ? '' : 'none'; };

  window.addEventListener('keydown', e => {
    if (e.ctrlKey && e.altKey && e.code === 'KeyC') { togglePanel(); return; }
    if (/INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '')) return;
    if (e.shiftKey && e.key.toLowerCase() === 'l') { S.glow = !S.glow; saveS(); applyGlow(); }
    else if (e.shiftKey && e.key.toLowerCase() === 'x') addZone();
    else if (e.shiftKey && e.key.toLowerCase() === 'z') undoZone();
    else if (e.altKey && e.code === 'KeyM') { S.ndPage = S.ndPage === 'map' ? 'plan' : 'map'; saveS(); syncPanel(); e.preventDefault(); }
    else if (e.altKey && (e.key === '[' || e.key === ']')) { stepRange(e.key === ']' ? 1 : -1); e.preventDefault(); }
  });

  function diag() {
    const ac = AC(); if (!ac) return;
    const rows = [];
    Object.keys(ac.parts || {}).forEach(n => {
      const p = ac.parts[n]; if (!p) return;
      const rn = rendererNameOf(p);
      if (rn || p.rendererInstance || p.canvasAPI) rows.push({ part: n, renderer: rn || '', hasCanvas: !!p.canvasAPI });
    });
    console.table(rows);
    log('renderers:', window.instruments && Object.keys(instruments.renderers || {}));
    log('settings', JSON.stringify(S), 'geofs.version', geofs.version, 'is787', aircraftIs787());
    log('near navaids:', NS.near.slice(0, 8), 'runways:', NS.rw.length, 'tuned:', NS.tuned);
    return rows;
  }

  /* ================================================================== *
   * BOOT + CONSOLE API
   * ================================================================== */
  let started = false, tries = 0;
  const boot = setInterval(() => {
    tries++;
    if (document.body && window.geofs && geofs.aircraft && geofs.aircraft.instance && window.instruments) {
      if (!started) {
        started = true; loadFont(); pickFont(); buildPanel(); tick(); setInterval(tick, CFG.watchMs);
        setInterval(() => { try { loadFont(); if (!REALFONT) pickFont(); applyGlow(); hookZones(); updateHalo(); status(); } catch (e) {} }, 500);
        log('v5.3.0 loaded');
      }
      clearInterval(boot);
    }
    if (tries > 7200) clearInterval(boot);
  }, 500);

  const api = window.g787 = {
    scan() {
      const ac = AC(); if (!ac) return null;
      const rows = Object.keys(ac.parts).map(n => {
        const p = ac.parts[n];
        return { name: n, parent: p.parent, renderer: rendererNameOf(p) || '', include: String(p.include || ''),
                 pos: p.position && p.position.map(r4).join(','), rot: p.rotation && p.rotation.map(v => r4(v / D2R)).join(','), scale: p.scale && p.scale.map(r4).join(',') };
      }).filter(r => r.renderer || /pfd|glass|screen|panel|display|eicas|mfd|cockpit|hud/i.test(r.name + r.include));
      console.table(rows);
      return rows;
    },
    status() {
      const ac = AC();
      return { is787: aircraftIs787(), cockpit: inCockpit(), pfdParts: ac ? pfdParts(ac).map(p => p[0]) : [], hookedRenderers: Object.keys(hooked),
               screens: slots.map(s => ({ id: s.id, enabled: !!state.enabled[s.id], content: contentOf(s), attached: !!(ac && ac.parts[s.partName]), usedNativeTemplate: !!s.usedTemplate })) };
    },
    open: togglePanel, diag,
    set: setOpts, stepRange, getRange: () => (S.auto ? 'auto' : S.range), setRange: r => setOpts({ range: r }),
    setPfd(mode) { S.pfdMode = mode; saveS(); syncPanel(); },
    setContent(id, what) { state.content[id] = what; save(); syncPanel(); },
    setFont(n, c) { customFont = n || ''; try { localStorage.setItem('g787-font', customFont); } catch (e) {} pickFont(); if (c) CONDENSE = c; return S.fontName; },
    usePfd(partName) { if (state.manualPfd.indexOf(partName) < 0) state.manualPfd.push(partName); save(); tick(); },
    place(id, position, rotation, scale, parent) {
      state.slots[id] = { parent: parent || 'root', position, rotation: rotation || [0, 0, 0], scale: scale || [1, 1, 1] };
      state.enabled[id] = true; save();
      const ac = AC(), s = slots.find(x => x.id === id); if (ac && s) { removePart(ac, s.partName); tick(); }
    },
    rebuild() { const ac = AC(); if (!ac) return; slots.forEach(s => removePart(ac, s.partName)); Object.keys(geofs.includes).filter(k => k.indexOf('g787-') === 0).forEach(k => delete geofs.includes[k]); tick(); },
    rescanNav() { navScanAt = 0; scanNav(); return S.navPath; },
    glowParts(a) { glowNames = a; applyGlow(); },
    parts() { const inst = AC(); const r = Object.keys(inst.parts || {}).filter(k => { const p = inst.parts[k]; return p && p['3dmodel'] && p['3dmodel']._model; }); const g = cockpitModels().map(x => x.name); console.table(r.map(k => ({ part: k, glowing: g.indexOf(k) !== -1 }))); return r; },
    zoneAdd: addZone, zoneScale: scaleLast, zoneUndo: undoZone, zoneClear: clearZones, zones: () => ZN.map(z => z.slice()),
    force(v) { S.force = !!v; },
    export() { const s = JSON.stringify({ state, look: PERSIST.reduce((o, k) => (o[k] = S[k], o), {}) }); console.log(s); return s; },
    import(s) { const o = JSON.parse(s); if (o.state) state = Object.assign(state, o.state); if (o.look) Object.assign(S, o.look); save(); saveS(); this.rebuild(); },
    resetAll() { state.slots = {}; state.sizeMul = {}; save(); this.rebuild(); },
    _t: { slots, state: () => state, S, NS, CFG, drawScreen, drawND, drawEICAS }
  };
})();
