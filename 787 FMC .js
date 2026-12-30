// ==UserScript==
// @name         GeoFS 787 Lower MFD CDUs + MFKs
// @namespace    geofs-787-lower-cdu
// @version      2.2.0
// @description  Two 787 CDUs on the lower centre display, each driven by its own 3D multifunction keypad, locked to the cockpit in 3D.
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @match        https://*.geo-fs.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * SETUP (once per aircraft): cockpit view, click "787 CDU" (bottom left) > Align.
 * Drag the 4 dots of each surface onto the lower display and the two keypads, then click "Lock".
 * Panel colour (keypads AND the 787 MCP panels, if installed) is the cockpit grey-blue and follows the sun.
 * "Match colour" then a click on bare cockpit changes it.
 * Cursor control: click either side / drag / wheel to move the CDU cursor, click the centre (SEL) to select.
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

  /* ================= 787 checklists (normal + requested non-normal) ================= */
  const NORMAL_CHECKLISTS = [
    {
      id: 'PREFLIGHT', title: 'PREFLIGHT',
      items: [
        ['FLIGHT INSTR', 'HDG / ALT'],
        ['PARKING BRAKE', 'SET'],
        ['FUEL CONTROLS', 'CUTOFF']
      ]
    },
    {
      id: 'BEFORE_START', title: 'BEFORE START',
      items: [
        ['FLIGHT DECK DR', 'LOCKED'],
        ['PASSENGER SIGNS', 'SET'],
        ['MCP / V-SPEEDS', 'SET'],
        ['CDU PREFLIGHT', 'COMPL'],
        ['TRIM UNITS', 'SET'],
        ['BRIEFING', 'COMPL'],
        ['BEACON', 'ON']
      ]
    },
    {
      id: 'BEFORE_TAXI', title: 'BEFORE TAXI',
      items: [
        ['ANTI-ICE', 'AS REQ'],
        ['RECALL', 'CHECKED'],
        ['AUTOBRAKE', 'RTO'],
        ['FLIGHT CONTROLS', 'CHECKED'],
        ['GROUND EQUIP', 'CLEAR']
      ]
    },
    {
      id: 'BEFORE_TAKEOFF', title: 'BEFORE TAKEOFF',
      items: [
        ['FLAPS', 'SET'],
        ['SPEEDBRAKES', 'DOWN'],
        ['TAKEOFF THRUST', 'SET']
      ]
    },
    {
      id: 'AFTER_TAKEOFF', title: 'AFTER TAKEOFF',
      items: [
        ['LANDING GEAR', 'UP'],
        ['FLAPS', 'UP']
      ]
    },
    {
      id: 'CLIMB_CRUISE', title: 'CLIMB / CRUISE',
      items: [
        ['ALTIMETERS', 'STD / SET'],
        ['ANTI-ICE', 'AS REQ'],
        ['FUEL / EICAS', 'MONITORED']
      ]
    },
    {
      id: 'DESCENT_APPR', title: 'DESCENT / APPR',
      items: [
        ['AT / AP', 'AS REQ'],
        ['FUEL / AUTOBRAKE', 'SET'],
        ['APPR BRIEFING', 'COMPL'],
        ['LANDING DATA', 'VREF SET']
      ]
    },
    {
      id: 'LANDING', title: 'LANDING',
      items: [
        ['SPEEDBRAKE', 'ARMED'],
        ['LANDING GEAR', 'DOWN'],
        ['FLAPS', 'LANDING']
      ]
    },
    {
      id: 'SHUTDOWN', title: 'SHUTDOWN',
      items: [
        ['HYDRAULICS', 'SET'],
        ['FUEL PUMPS', 'OFF'],
        ['FLAPS', 'UP'],
        ['PARKING BRAKE', 'SET'],
        ['FUEL CONTROLS', 'CUTOFF'],
        ['WEATHER RADAR', 'OFF']
      ]
    },
    {
      id: 'SECURE', title: 'SECURE',
      items: [
        ['IRS', 'OFF'],
        ['EMER LIGHTS', 'OFF'],
        ['PACKS', 'OFF'],
        ['BATTERY / EXT PWR', 'AS REQ']
      ]
    }
  ];

  // Requested non-normal checklists only: APU/Engine, Anti-Ice, Landing Gear, Fuel
  const NON_NORMAL_CHECKLISTS = [
    {
      id: 'NN_APU_ENG', title: 'APU / ENGINE',
      items: [
        ['APU / ENG EICAS', 'REVIEW'],
        ['THRUST LEVERS', 'IDLE'],
        ['ENG FUEL / START', 'AS REQ'],
        ['APU / ELEC LOADS', 'MANAGE']
      ]
    },
    {
      id: 'NN_ANTI_ICE', title: 'ANTI-ICE',
      items: [
        ['WING / ENG A-I', 'SELECT'],
        ['ICE DETECT / TAT', 'MONITOR'],
        ['WINDOW HEAT', 'CHECK']
      ]
    },
    {
      id: 'NN_GEAR', title: 'LANDING GEAR',
      items: [
        ['GEAR LEVER', 'CYCLE / DN'],
        ['EICAS GEAR IND', 'VERIFY'],
        ['BRAKE / HYD SYS', 'CHECK']
      ]
    },
    {
      id: 'NN_FUEL', title: 'FUEL',
      items: [
        ['FUEL QTY / IMBAL', 'CHECK'],
        ['CROSSFEED / PUMPS', 'SET'],
        ['DIVERT / FUEL', 'EVALUATE']
      ]
    }
  ];

  /* ================= saved configuration + flight data ================= */
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
  const cfg = Object.assign({ shown: true, drawKeys: true, force: false, surf: {} }, saved.cfg);
  const fresh = () => ({
    refApt: '', gate: '', irs: null, origin: '', dest: '', rwy: '', coRte: '', flt: '', route: [], active: false,
    sid: '', trans: '', star: '', appr: '', arrTrans: '', arrRwy: '',
    fuel: 0, zfw: 0, resv: 0, ci: '', crz: 0, cg: 0, step: 'ICAO',
    sel: null, oat: null, to: 0, clb: 0, flaps: 0, accel: 1500, thr: 1500, toCg: 0, v1: 0, vr: 0, v2: 0,
    apprFlap: 0, apprSpd: 0, apprWt: 0, spdRestr: '250/10000', trAlt: 18000, fix: '', fixRad: '', userFix: {},
    chkDone: {}
  });
  const F = Object.assign(fresh(), saved.fms);
  if (!F.chkDone || typeof F.chkDone !== 'object') F.chkDone = {};
  let backup = null, execPending = false, flexArmed = false, thrustTouched = false;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg, fms: F })); } catch (e) {} };

  // two CDUs: shared flight data, separate page / scratchpad / message
  const cdu = [0, 1].map(() => ({ page: 'IDENT', sub: 0, scratch: '', msg: '', show: 'CDU', syn: 'fuel', def: null, chkMode: 'NORM', chkIdx: 0 }));

  /* ================= checklist helpers ================= */
  const chkKey = (mode, listIdx, itemIdx) => mode + ':' + NORMAL_CHECKLISTS.concat(NON_NORMAL_CHECKLISTS).map(x => x.id)[listIdx] + ':' + itemIdx;
  function getChkList(c) {
    const pool = c.chkMode === 'NONNORM' ? NON_NORMAL_CHECKLISTS : NORMAL_CHECKLISTS;
    c.chkIdx = ((c.chkIdx % pool.length) + pool.length) % pool.length;
    return { pool, list: pool[c.chkIdx] };
  }
  function toggleChkItem(c, slotIdx) {
    const { list } = getChkList(c);
    const itemIdx = c.sub * 5 + slotIdx;
    if (itemIdx < 0 || itemIdx >= list.items.length) return;
    const k = c.chkMode + ':' + list.id + ':' + itemIdx;
    F.chkDone[k] = !F.chkDone[k];
  }
  function resetChkList(c) {
    const { list } = getChkList(c);
    list.items.forEach((_, i) => { delete F.chkDone[c.chkMode + ':' + list.id + ':' + i]; });
    c.sub = 0;
  }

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

  /* ================= pages ================= */
  const PAGES = {
    IDENT: c => ({
      title: 'IDENT',
      L: [T('MODEL', (acName().match(/787-?(8|9|10)/) || ['787-9'])[0]), T('NAV DATA', '----------'), T('DRAG/FF', '+0.0/+0.0'),
        T('OP PROGRAM', '-------------'), T('OPC', ''), nav(c, '<INDEX', 'INDEX')],
      R: [T('ENGINES', 'GEnx-1B'), T('ACTIVE', 'GEOFS DB'), T('', 'BUILT-IN'), T('CHECKLIST', 'CHKL>', { fn: go(c, 'CHKL') }), null, nav(c, 'POS INIT>', 'POS')],
      dash: true
    }),
    INDEX: c => ({
      title: 'INIT/REF INDEX',
      L: [nav(c, '<IDENT', 'IDENT'), nav(c, '<POS', 'POS'), nav(c, '<PERF', 'PERF'), nav(c, '<TAKEOFF', 'TAKEOFF'), nav(c, '<APPROACH', 'APPR'), nav(c, '<THRUST LIM', 'THRUST')],
      R: [nav(c, 'CHECKLIST>', 'CHKL'), null, null, null, null, null]
    }),
    CHKL: c => {
      const { pool, list } = getChkList(c);
      const pageCount = Math.max(1, Math.ceil(list.items.length / 5));
      c.sub = Math.min(c.sub, pageCount - 1);
      const base = c.sub * 5;
      const L = [], R = [];
      for (let i = 0; i < 5; i++) {
        const idx = base + i, item = list.items[idx];
        if (!item) continue;
        const done = !!F.chkDone[c.chkMode + ':' + list.id + ':' + idx];
        L[i] = T(done ? 'CHK DONE' : 'ITEM', item[0], {
          col: done ? '#35ff6a' : '#fff',
          fn: () => toggleChkItem(c, i)
        });
        R[i] = T(done ? 'COMPLETE' : 'ACTION', (done ? '[OK] ' : '[ ] ') + item[1], {
          col: done ? '#35ff6a' : '#ffd84a',
          fn: () => toggleChkItem(c, i)
        });
      }
      L[5] = T(c.chkMode === 'NORM' ? 'SELECTED' : 'MODE', '<NORMAL', {
        col: c.chkMode === 'NORM' ? '#35ff6a' : '#fff',
        fn: () => { c.chkMode = 'NORM'; c.chkIdx = 0; c.sub = 0; }
      });
      R[5] = T(c.chkMode === 'NONNORM' ? 'SELECTED' : 'MODE', 'NON-NORM>', {
        col: c.chkMode === 'NONNORM' ? '#ffd84a' : '#fff',
        fn: () => { c.chkMode = 'NONNORM'; c.chkIdx = 0; c.sub = 0; }
      });
      const doneCount = list.items.reduce((acc, _, idx) => acc + (F.chkDone[c.chkMode + ':' + list.id + ':' + idx] ? 1 : 0), 0);
      return {
        title: (c.chkMode === 'NORM' ? 'NORM ' : 'NON-NORM ') + list.title + ' (' + doneCount + '/' + list.items.length + ')',
        pages: pageCount,
        L, R,
        mid: ['', '', '', '', (c.chkIdx + 1) + '/' + pool.length + ' LIST'],
        dash: true
      };
    },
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
  // Forward screens have their own CDUs (never mirrored). A keypad drives the forward CDU on its
  // side whenever its own lower half is showing something else and that forward screen shows CDU/CHKL.
  const DB = window.G787DB || (window.G787DB = { pages: {} });
  const FWD = ['eicas', 'systems'];
  function target(side) {
    if (typeof side !== 'number' || cdu[side].show === 'CDU') return side;
    const id = FWD[side], p = DB.screenPage && DB.screenPage(id);
    return cdu[id] && (p === 'cdu' || p === 'chkl' || p === 'comm') ? id : side;
  }
  function press(side, k) {
    let c = cdu[side];
    if (k === 'SYS') {                                    // SYS again = next synoptic
      const list = (DB.pages.sys && DB.pages.sys.list) || ['fuel'];
      if (c.show === 'SYS') c.syn = list[(list.indexOf(c.syn) + 1) % list.length];
      c.show = 'SYS'; c.cursor = null; return;
    }
    if (k === 'ND') { c.show = c.show === 'ND' ? 'ENG' : 'ND'; return; }   // ND again = EICAS
    if (k === 'INFO' || k === 'CDU') { c.show = k; return; }
    if (k === 'CHKL') { c.show = 'CDU'; c.page = 'CHKL'; c.sub = 0; return; }
    if (k === 'COMM') { c.show = 'CDU'; c.page = 'CHKL'; c.chkMode = c.chkMode === 'NONNORM' ? 'NORM' : 'NONNORM'; c.chkIdx = 0; c.sub = 0; return; }
    side = target(side); c = cdu[side];
    if (c.show !== 'CDU') return;
    if (c.page === 'CHKL') {
      if (k === 'EXEC') { resetChkList(c); return; }
      if (k === 'PREV' || k === 'NEXT') {
        const { pool } = getChkList(c);
        c.chkIdx = (c.chkIdx + (k === 'NEXT' ? 1 : pool.length - 1)) % pool.length;
        c.sub = 0;
        return;
      }
      if (k === 'ENTER') {
        const { list } = getChkList(c);
        const start = c.sub * 5;
        const nextIdx = list.items.findIndex((_, idx) => idx >= start && !F.chkDone[c.chkMode + ':' + list.id + ':' + idx]);
        if (nextIdx >= 0) {
          c.sub = Math.floor(nextIdx / 5);
          F.chkDone[c.chkMode + ':' + list.id + ':' + nextIdx] = true;
        }
        return;
      }
      if (k === 'CLR') { c.msg = ''; c.scratch = ''; return; }
    }
    if (k === 'EXEC') return exec();
    if (k === 'PREV' || k === 'NEXT') {
      const n = (c.def && c.def.pages) || 1;
      c.sub = (c.sub + (k === 'NEXT' ? 1 : n - 1)) % n;
      return;
    }
    if (k === 'CLR') { if (c.msg) c.msg = ''; else c.scratch = c.scratch === 'DELETE' ? '' : c.scratch.slice(0, -1); return; }
    c.msg = '';
    if (k === 'ENTER') {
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
  const box = (g, x, y, w, h, fill, stroke, lw) => { if (fill) { g.fillStyle = fill; g.fillRect(x, y, w, h); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1.5; g.strokeRect(x, y, w, h); } };
  const flash = {};

  function button(g, s, hits, id, x, y, w, h, lines, fn, o) {
    o = o || {};
    const down = flash[s + id] > Date.now();
    box(g, x, y, w, h, down ? '#c9ced6' : o.fill || '#8b8d8c', o.stroke || '#d7d9d8', 1.5);
    lines.forEach((l, i) => text(g, l, x + w / 2, y + h / 2 + 5 + (i - (lines.length - 1) / 2) * 14, o.size || 15, down ? '#000' : '#fff', 'center'));
    hits.push({ x, y, w, h, id: s + id, fn });
  }

  // Middle main FMC overlay — untouched[cite: 1]
  const LSY = [71, 111, 152, 192, 233, 274];
  function drawCDU(g, side, ox, hits) {
    const c = cdu[side], id = 'cdu' + side;
    g.save(); g.translate(ox, 0);
    if (c.show === 'SYS' || c.show === 'ND' || c.show === 'ENG') {       // pages from the shared database
      c.def = null; c.lsks = [];
      const page = DB.pages[c.show === 'SYS' ? 'sys' : c.show === 'ND' ? 'nd' : 'eng'];
      box(g, 0, 0, 420, 548, '#000');
      if (!page) text(g, 'GLASS COCKPIT ADDON NOT LOADED', 210, 150, 15, '#fff', 'center');
      else if (c.show === 'SYS') {
        c.lsks = page.draw(g, 420, 548, c.syn, c.cursor).map(t => ({ x: t.x + ox, y: t.y, w: t.w, h: t.h, id: id + 'tab' + t.id, fn: () => { c.syn = t.id; } }));
        hits.push(...c.lsks);
        c.where = 'SYS';
      } else page.draw(g, 420, 548);
      g.restore(); return;
    }
    box(g, 0, 0, 420, 548, '#777c8d');
    const d = new Date();
    text(g, utc().slice(0, 2) + ':' + utc().slice(2) + ' z', 8, 17, 17);
    text(g, pad(d.getUTCDate()) + ' ' + 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2), 412, 17, 17, '#fff', 'right');
    box(g, 42, 23, 331, 265, '#1b252d', '#aeb3bc', 1);
    if (c.show !== 'CDU') {
      c.def = null; c.lsks = [];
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
    c.lsks = hitsL;
    const where = c.page + ':' + c.sub;
    if (c.where !== where) { c.where = where; c.cursor = null; }
    const cur = hitsL[c.cursor];
    if (cur) { g.strokeStyle = '#ff5cf0'; g.lineWidth = 2; g.strokeRect(cur.x - ox + (cur.x === ox ? 46 : 0), cur.y + 2, 160, 35); }
    const footLine = c.page === 'CHKL' ? 'LSK:TOGGLE  ENTER:NEXT ITEM  EXEC:RESET' : (c.msg || c.scratch);
    box(g, 57, 292, 295, 26, '#1b252d', '#d7d9d8', 1.5);
    text(g, footLine, 64, 311, c.page === 'CHKL' ? 12 : 17, c.page === 'CHKL' ? '#9be7ff' : '#fff');

    const rows = [[['INIT', 'REF', 'INITREF'], ['RTE'], ['DEP', 'ARR', 'DEPARR'], ['ALTN'], ['VNAV']],
      [['FIX'], ['LEGS'], ['CHKL'], ['FMC', 'COMM', 'FMCCOMM'], ['PROG']],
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
    if (c.remote) {          // not clickable out there: the cursor knob also steps through the page buttons
      c.lsks = hitsL.concat(hb);
      const h = hb[c.cursor - hitsL.length];
      if (h) { g.strokeStyle = '#ff5cf0'; g.lineWidth = 3; g.strokeRect(h.x - ox, h.y, h.w, h.h); }
    }
    g.restore();
  }

  /* ---- publish the CDU / checklist pages to the shared database ---- */
  function remoteCdu(id) {
    return cdu[id] || (cdu[id] = { page: 'IDENT', sub: 0, scratch: '', msg: '', show: 'CDU', def: null, chkMode: 'NORM', chkIdx: 0, remote: true });
  }
  DB.pages.cdu = {
    select(id, mode) {
      const c = remoteCdu(id);
      if (mode === 'cdu') { if (c.page === 'CHKL') c.page = 'IDENT'; }
      else { c.page = 'CHKL'; c.chkMode = mode === 'comm' ? 'NONNORM' : 'NORM'; c.chkIdx = 0; }
      c.sub = 0; c.cursor = null;
    },
    draw(g, w, h, id, mode) {
      if (!cdu[id]) this.select(id, mode || 'cdu');
      const k = Math.min(w / 420, h / 548);
      g.save(); g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
      g.translate((w - 420 * k) / 2, (h - 548 * k) / 2); g.scale(k, k);
      drawCDU(g, id, 0, []);
      g.restore();
    }
  };

  /* ================= surfaces: 3D-locked, clickable quads ================= */
  const DEFS = { mfd: { w: 840, h: 548, at: [0.5, 0.42] }, mfkL: { w: 215, h: 700, at: [0.2, 0.1] }, mfkR: { w: 215, h: 700, at: [0.8, 0.1] } };
  let aligning = false, drag = null;

  function defaultCorners(d) {
    const W = window.innerWidth, H = window.innerHeight, w = W * d.at[1], h = w * d.h / d.w;
    const x = W * d.at[0] - w / 2, y = Math.max(10, H - h - 20);
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(p => [p[0] / W, p[1] / H]);
  }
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
    el.style.cssText = 'position:fixed;left:0;top:0;transform-origin:0 0;z-index:999980;display:none;cursor:pointer;touch-action:none;background:transparent;width:' + d.w + 'px;height:' + d.h + 'px';
    cv.width = d.w * 2; cv.height = d.h * 2; cv.style.cssText = 'width:100%;height:100%;display:block;background:transparent';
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
    if (s.id !== 'mfd') s.el.style.pointerEvents = aligning ? 'auto' : 'none';   // keys are hit-tested in 3D
    s.dots.forEach((x, i) => { x.style.left = p[i][0] + 'px'; x.style.top = p[i][1] + 'px'; });
  }
  function draw(s) {
    const g = s.g;
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, s.d.w, s.d.h);
    s.hits = [];
    if (s.id === 'mfd') { drawCDU(g, 0, 0, s.hits); drawCDU(g, 1, 420, s.hits); box(g, 418, 0, 4, 548, '#101214'); }
  }
  const drawAll = () => surfaces.forEach(s => { try { draw(s); } catch (e) { console.error('[787 CDU]', e); } });

  const scene = () => { try { return geofs.api.viewer.scene; } catch (e) { return null; } };

  const partMatrix = p => { const m = p && p['3dmodel']; return (m && ((m._model && m._model.modelMatrix) || m.modelMatrix)) || null; };
  const rootMatrix = () => { try { const m = inst().object3d.model; return (m._model && m._model.modelMatrix) || m.modelMatrix; } catch (e) { return null; } };
  function cockpitRef() {
    const parts = (inst() && inst().parts) || {};
    for (const name of Object.keys(parts)) {
      const p = parts[name];
      if (name.indexOf('g787') === 0 || !p || !p.renderer || !/pfd|primary/i.test(name + ' ' + p.renderer.name)) continue;
      if (partMatrix(parts[p.parent])) return p.parent;
    }
    return 'root';
  }
  const refMatrix = ref => (!ref || ref === 'root' ? rootMatrix() : partMatrix(inst() && inst().parts[ref]));

  function anchor(s) {
    const sc = scene(), ref = cockpitRef(), mm = sc && refMatrix(ref);
    s.a = s.eye = null;
    if (!mm || typeof Cesium === 'undefined') return false;
    const C = Cesium.Cartesian3, inv = Cesium.Matrix4.inverse(mm, new Cesium.Matrix4());
    const toLocal = w => { const l = Cesium.Matrix4.multiplyByPoint(inv, w, new C()); return [l.x, l.y, l.z]; };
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
    const local = world.map((w, i) => {
      if (!w) { const r = sc.camera.getPickRay(pts[i]); w = C.add(r.origin, C.multiplyByScalar(r.direction, avg, new C()), new C()); }
      return toLocal(w);
    });
    const eye = toLocal(sc.camera.positionWC);
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const u = sub(local[2], local[0]), v = sub(local[3], local[1]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const mid = [0, 1, 2].map(k => (local[0][k] + local[1][k] + local[2][k] + local[3][k]) / 4);
    s.a = local.map(p => {
      const d = sub(p, eye), den = dot(d, n), t = Math.abs(den) > 1e-9 ? dot(sub(mid, eye), n) / den : 1;
      return [0, 1, 2].map(k => eye[k] + d[k] * t);
    });
    s.a[0][3] = ref;
    s.eye = eye;
    return true;
  }

  const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
  function quadGltf(c) {
    const N = 8, pos = [], uv = [], idx = [];
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const x = i / N, y = j / N;
      for (let k = 0; k < 3; k++) pos.push((c[0][k] * (1 - x) + c[1][k] * x) * (1 - y) + (c[3][k] * (1 - x) + c[2][k] * x) * y);
      uv.push(x, y);
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, d = a + N + 1;
      idx.push(a, d, a + 1, a + 1, d, d + 1);
    }
    const arrays = [new Float32Array(pos), new Float32Array(uv), new Uint16Array(idx)];
    const axis = k => arrays[0].filter((_, i) => i % 3 === k);
    return {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      materials: [{ doubleSided: true, alphaMode: 'BLEND' }],
      buffers: arrays.map(a => ({ byteLength: a.byteLength, uri: 'data:application/octet-stream;base64,' + b64(a.buffer) })),
      bufferViews: arrays.map((a, i) => ({ buffer: i, byteLength: a.byteLength })),
      accessors: [
        { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min: [0, 1, 2].map(k => Math.min(...axis(k))), max: [0, 1, 2].map(k => Math.max(...axis(k))) },
        { bufferView: 1, componentType: 5126, count: uv.length / 2, type: 'VEC2' },
        { bufferView: 2, componentType: 5123, count: idx.length, type: 'SCALAR' }
      ]
    };
  }
  function snapshot(s) {
    if (!s.copy) { s.copy = document.createElement('canvas'); s.copy.width = s.d.w; s.copy.height = s.d.h; }
    const g = s.copy.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, s.d.w, s.d.h); g.drawImage(s.el.firstChild, 0, 0, s.d.w, s.d.h);
    const data = g.getImageData(0, 0, s.d.w, s.d.h).data, words = new Uint32Array(data.buffer);
    let h = 0;
    for (let i = 0; i < words.length; i++) h = (Math.imul(h, 31) + words[i]) | 0;
    if (h === s.hash) return null;
    s.hash = h;
    return new Cesium.TextureUniform({ typedArray: new Uint8Array(data.buffer), width: s.d.w, height: s.d.h });
  }
  const bgValue = () => new Cesium.Cartesian4(16 / 255, 26 / 255, 28 / 255, 0);
  function dropModel(s) {
    if (s.model) try { scene().primitives.remove(s.model); } catch (e) {}
    s.model = s.built = s.shader = null;
  }
  function buildModel(s) {
    dropModel(s);
    const a = s.a;
    s.built = a; s.hash = null;
    const c = a.map(p => [0, 1, 2].map(k => p[k] + ((s.eye ? s.eye[k] : p[k]) - p[k]) * 0.015));
    s.shader = new Cesium.CustomShader({
      lightingModel: Cesium.LightingModel.UNLIT,
      isTranslucent: true,
      translucencyMode: Cesium.CustomShaderTranslucencyMode && Cesium.CustomShaderTranslucencyMode.TRANSLUCENT,
      uniforms: {
        u_tex: { type: Cesium.UniformType.SAMPLER_2D, value: snapshot(s) },
        u_bg: { type: Cesium.UniformType.VEC4, value: bgValue(s) }
      },
      fragmentShaderText:
        'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {\n' +
        '  vec4 t = texture(u_tex, fsInput.attributes.texCoord_0);\n' +
        '  material.diffuse = czm_srgbToLinear(t.rgb);\n' +
        '  material.alpha = t.a;\n' +
        '}'
    });
    const opts = { gltf: quadGltf(c), basePath: 'https://g787.invalid/' + s.id + '/' + Date.now() + '/', upAxis: Cesium.Axis.Z, forwardAxis: Cesium.Axis.X, customShader: s.shader, show: false };
    const failed = e => console.error('[787 CDU] 3D panel failed, using screen overlay', e);
    try {
      const made = Cesium.Model.fromGltfAsync ? Cesium.Model.fromGltfAsync(opts) : Promise.resolve(Cesium.Model.fromGltf(opts));
      made.then(m => { if (s.built === a) s.model = scene().primitives.add(m); else m.destroy(); }).catch(failed);
    } catch (e) { failed(e); }
  }

  let texAt = 0;
  function syncModels() {
    const upload = Date.now() - texAt > 200;
    if (upload) texAt = Date.now();
    surfaces.filter(s => s.id === 'mfd').forEach(s => {
      try {
        if (!s.a || s.a.length !== 4) dropModel(s);
        else if (s.built !== s.a && is787() && refMatrix(s.a[0][3])) buildModel(s);
        const m = s.model, mm = m && !m.isDestroyed() && s.a && refMatrix(s.a[0][3]);
        if (m && !m.isDestroyed()) m.show = !!(mm && !aligning && cfg.shown && is787() && inCockpit());
        if (mm) {
          Cesium.Matrix4.clone(mm, m.modelMatrix);
          s.shader.setUniform('u_bg', bgValue(s));
          const tex = upload && snapshot(s);
          if (tex) s.shader.setUniform('u_tex', tex);
        }
        s.el.firstChild.style.opacity = mm && m.ready && !aligning ? 0 : 1;
      } catch (e) { if (!s.err) { s.err = 1; console.error('[787 CDU]', e); } }
    });
  }

  let preHooked = false;
  function track() {
    const sc = scene(), C = window.Cesium && Cesium.Cartesian3;
    if (!sc || !C) return;
    if (!preHooked) { sc.preRender.addEventListener(syncModels); preHooked = true; }
    const T3 = Cesium.SceneTransforms, project = T3 && (T3.worldToWindowCoordinates || T3.wgs84ToWindowCoordinates);
    if (aligning || !project) return;
    const canvas = sc.canvas, off = canvas.getBoundingClientRect();
    const sx = off.width / Math.max(1, canvas.clientWidth || off.width);
    const sy = off.height / Math.max(1, canvas.clientHeight || off.height);
    surfaces.forEach(s => {
      const mm = s.a && s.a.length === 4 && refMatrix(s.a[0][3]);
      if (!mm) return;
      const out = [];
      for (const a of s.a) {
        const world = Cesium.Matrix4.multiplyByPoint(mm, new C(a[0], a[1], a[2]), new C());
        const win = project.call(T3, sc, world, new Cesium.Cartesian2());
        if (!win || !isFinite(win.x) || !isFinite(win.y)) break;
        out.push([(off.left + win.x * sx) / window.innerWidth, (off.top + win.y * sy) / window.innerHeight]);
      }
      s.behind = out.length !== 4;
      if (!s.behind) s.cur = out;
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

  /* ================= MFK keypads: real 3D models (same renderer and lighting rules as the 787 MCP) ================= */
  const MW = 215, MH = 700;      // keypad size in panel units

  // every part of the keypad: k = key code, x/y = centre, w/h = size, r = radius for round keys
  const KEYS = [];
  const mk = (k, x, y, w, h, o) => KEYS.push(Object.assign({ k, x, y, w, h, t: [k], s: 15 }, o));
  [['SYS', 'CDU', 'INFO'], ['CHKL', 'COMM', 'ND']].forEach((row, j) => row.forEach((k, i) => mk(k, 55 + i * 52, 49 + j * 40, 42, 28, { s: 12, box: k === 'CDU' })));
  [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['.', '0', '+/-']].forEach((row, j) => row.forEach((k, i) => mk(k, 36 + i * 37, 148 + j * 39, 32, 32, { r: 16, s: k === '.' ? 30 : 16 })));
  mk('ENTER', 176, 207, 38, 78, { t: ['E', 'N', 'T', 'E', 'R'], s: 12 });   // right-hand side on BOTH keypads
  ['ABCDE', 'FGHIJ', 'KLMNO', 'PQRST', 'UVWXY', ['Z', 'SP', 'DEL', '/', 'CLR']].forEach((row, j) => Array.from(row).forEach((k, i) =>
    mk(k, 27 + i * 40.25, 323 + j * 40, 32, 30, { s: k.length > 1 ? 12 : 17, ring: 'NSEW'.indexOf(k) >= 0 })));
  mk('PREV', 34, 585, 44, 32, { t: ['PREV', 'PAGE'], s: 11 });
  mk('NEXT', 84, 585, 44, 32, { t: ['NEXT', 'PAGE'], s: 11 });
  mk('EXEC', 167, 587, 66, 40, { s: 16 });
  const KNOB = { k: 'CUR', x: 107, y: 648, r: 25 };

  /* ---- cursor control: turn to step through the CDU line keys, push SEL to select ---- */
  let knobAngle = 0;
  const cursorCdu = side => cdu[target(side)];
  function turnCursor(side, n) {
    const c = cursorCdu(side), len = (c.lsks || []).length;
    knobAngle += n * 0.3;
    if (!len || (c.show !== 'CDU' && c.show !== 'SYS')) return;
    c.cursor = c.cursor === null || c.cursor === undefined ? (n > 0 ? 0 : len - 1) : (c.cursor + n + len) % len;
  }
  function selectCursor(side) {
    const c = cursorCdu(side), t = (c.show === 'CDU' || c.show === 'SYS') && (c.lsks || [])[c.cursor];
    if (t) t.fn();
  }

  /* ---- sunlight ---- */
  let day = 1, sunAt = 0, night = false;
  function sunlight() {
    if (Date.now() - sunAt < 1000) return day;
    sunAt = Date.now();
    try {
      const v = geofs.api.viewer, T = Cesium.Transforms, C3 = Cesium.Cartesian3, jd = v.clock.currentTime;
      const m = T.computeIcrfToFixedMatrix(jd) || T.computeTemeToPseudoFixedMatrix(jd);
      const sun = Cesium.Matrix3.multiplyByVector(m, Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd), new C3());
      const t = Math.max(0, Math.min(1, (C3.dot(C3.normalize(sun, sun), C3.normalize(v.camera.positionWC, new C3())) + 0.1) / 0.35));
      day = t * t * (3 - 2 * t);
    } catch (e) {}
    return day;
  }

  /* ---- WebGL ---- */
  const ov = document.createElement('canvas');
  ov.style.cssText = 'position:fixed;pointer-events:none;z-index:999979;display:none';
  document.body.appendChild(ov);
  const gl = ov.getContext('webgl2', { premultipliedAlpha: false, antialias: true });
  if (!gl) console.error('[787 CDU] WebGL2 is needed for the 3D keypads');
  let prog, U, AT, pads = [];
  const dark = [0.055, 0.058, 0.066], body = [0.13, 0.135, 0.148], metal = [0.56, 0.58, 0.62], grey = [0.62, 0.63, 0.6], black = [0.022, 0.022, 0.026], white = [0.93, 0.93, 0.89];
  const circle = (r, n = 28, cx = 0, cy = 0, knurl = 0) => Array.from({ length: n }, (_, i) => { const q = i % 2 ? r * (1 - knurl) : r; return [cx + q * Math.cos(i / n * 6.2832), cy + q * Math.sin(i / n * 6.2832)]; });
  const rect = (w, h, cx = 0, cy = 0, k = 0) => {
    const a = w / 2, b = h / 2;
    return (k ? [[-a + k, -b], [a - k, -b], [a, -b + k], [a, b - k], [a - k, b], [-a + k, b], [-a, b - k], [-a, -b + k]] : [[-a, -b], [a, -b], [a, b], [-a, b]]).map(([x, y]) => [x + cx, y + cy]);
  };
  // extrude an outline from z0 to z1; flag 0 = plain, 1 = legend on top, 2 = lamp (unlit)
  function prism(m, pts, z0, z1, col, scale = 1, flag = 0) {
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const top = pts.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
    const v = (p, z, n, t) => m.push(p[0], p[1], z, ...n, ...col, t);
    pts.forEach((a, i) => {
      const j = (i + 1) % pts.length, b = pts[j], nx = b[1] - a[1], ny = a[0] - b[0], L = Math.hypot(nx, ny) || 1, n = [nx / L, ny / L, 0.25], side = flag > 1.5 ? flag : 0;
      v(a, z0, n, side); v(b, z0, n, side); v(top[j], z1, n, side); v(a, z0, n, side); v(top[j], z1, n, side); v(top[i], z1, n, side);
      v([cx, cy], z1, [0, 0, 1], flag); v(top[i], z1, [0, 0, 1], flag); v(top[j], z1, [0, 0, 1], flag);
    });
    return m;
  }
  function mesh(data) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return { b, n: data.length / 10 }; }
  const cache = {};
  const part = (key, build) => cache[key] || (cache[key] = mesh(build([])));
  const keyMesh = c => c.r
    ? part('round' + c.r, m => { prism(m, circle(c.r), 0, 8, dark, 0.95); return prism(m, circle(c.r - 1.5), 8, 13, black, 0.86, 1); })
    : part('key' + c.w + 'x' + c.h, m => { prism(m, rect(c.w, c.h, 0, 0, 5), 0, 8, dark, 0.97); return prism(m, rect(c.w - 2, c.h - 2, 0, 0, 5), 8, 13, black, 0.88, 1); });
  const knobMesh = () => part('cursor', m => {
    prism(m, circle(KNOB.r, 48, 0, 0, 0.11), 4, 19, grey, 0.95); prism(m, circle(KNOB.r * 0.9, 40), 19, 23, grey.map(v => v * 1.1), 0.9);
    prism(m, circle(KNOB.r * 0.54, 32), 23, 24.5, black, 0.94, 1);        // black SEL cap
    return prism(m, rect(3, 8, 0, -KNOB.r * 0.72), 23, 24.5, white);
  });
  const lampMesh = on => part('lamp' + on, m => prism(m, rect(26, 6), 0, 4, on ? [1, 0.82, 0.25] : [0.13, 0.1, 0.05], 0.85, 2));

  function plateMesh() {
    const m = [];
    const screw = (x, y) => { prism(m, circle(7, 14, x, y), 0, 4, metal, 0.8); prism(m, rect(9, 1.8, x, y), 4, 4.6, black); };
    prism(m, rect(MW, MH, MW / 2, MH / 2, 9), -14, 0, [-1, 0, 0], 0.99, 1);
    [[13, 16], [MW - 13, 16], [13, MH - 14], [MW - 13, MH - 14], [163, 273], [40, 631], [177, 631]].forEach(p => screw(...p));
    KEYS.forEach(c => prism(m, c.r ? circle(c.r + 2.5, 28, c.x, c.y) : rect(c.w + 5, c.h + 5, c.x, c.y, 6), 0, 2, dark, 0.95));   // shadow gap round each key
    prism(m, circle(KNOB.r * 1.2, 40, KNOB.x, KNOB.y), 0, 4, dark, 0.92);
    prism(m, rect(32, 11, 167, 553, 3), 0, 2, black, 0.95);                                                                      // EXEC lamp housing
    return mesh(m);
  }

  const model = (x, y, z, rz = 0) => { const a = Math.cos(rz), b = Math.sin(rz); return new Float32Array([a, b, 0, 0, -b, a, 0, 0, 0, 0, 1, 0, x, y, z, 1]); };
  function drawMesh(o, mat) {
    gl.bindBuffer(gl.ARRAY_BUFFER, o.b);
    [[3, 0], [3, 12], [3, 24], [1, 36]].forEach(([n, at], i) => { gl.enableVertexAttribArray(AT[i]); gl.vertexAttribPointer(AT[i], n, gl.FLOAT, false, 40, at); });
    gl.uniformMatrix4fv(U.M, false, mat); gl.drawArrays(gl.TRIANGLES, 0, o.n);
  }

  /* legends: one texture per keypad, projected onto the plate and key tops */
  function paintLegends(pad) {
    if (pad.night === night) { gl.bindTexture(gl.TEXTURE_2D, pad.tex); return; }
    pad.night = night;
    const cv = document.createElement('canvas'); cv.width = MW * 4; cv.height = MH * 4;
    const g = cv.getContext('2d'), ink = night ? '#ffe3b0' : '#f1efe2';
    g.scale(4, 4); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = g.strokeStyle = ink; g.shadowColor = night ? '#ffb45a' : ink; g.shadowBlur = night ? 9 : 1;
    const txt = (t, x, y, s) => { g.font = 'bold ' + s + 'px "Futura Condensed","Roboto Condensed","Arial Narrow",Arial,sans-serif'; g.fillText(t, x, y); };
    txt('LOWER MFD', MW / 2, 17, 14); txt('CURSOR CONTROL', KNOB.x, 687, 13); txt('SEL', KNOB.x, KNOB.y + 1, 13);
    KEYS.forEach(c => {
      const gap = c.s * 1.08;
      c.t.forEach((l, i) => txt(l, c.x, c.y + 0.5 + (i - (c.t.length - 1) / 2) * gap, c.s));
      g.lineWidth = 1.4;
      if (c.ring) { g.beginPath(); g.arc(c.x, c.y, 11, 0, 6.2832); g.stroke(); }          // ring round the letter only
      if (c.box) { g.beginPath(); g.rect(c.x - 15, c.y - 9, 30, 18); g.stroke(); }        // ring round the CDU text only
    });
    gl.bindTexture(gl.TEXTURE_2D, pad.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    // the canvas is not a power of two, which WebGL2 mipmaps handle
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const af = gl.getExtension('EXT_texture_filter_anisotropic'); if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  if (gl) {
    const shader = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(h)); return h; };
    prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, `attribute vec3 p,n,c; attribute float t; uniform mat4 V,M; uniform mediump vec2 dim; varying vec3 N,col; varying vec2 uv; varying float tx;
      void main(){ vec4 q=M*vec4(p,1.); gl_Position=V*q; uv=q.xy/dim; N=mat3(M)*n; col=c; tx=t; }`));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, `precision mediump float; varying vec3 N,col; varying vec2 uv; varying float tx; uniform sampler2D s; uniform vec3 base; uniform float amb; uniform mediump vec2 dim;
      void main(){ float l=max(dot(normalize(N),normalize(vec3(-.35,-.6,.72))),0.);
        float grain=fract(sin(dot(floor(uv*dim/1.6),vec2(12.9898,78.233)))*43758.5453)-.5;
        vec3 o = col.r<0. ? base*(-col.r)*(.8+.28*l)*(1.+grain*.02) : col*(.45+.75*l)*amb;
        if(tx>1.5) o=col; else if(tx>.5){ vec4 d=texture2D(s,uv); o=mix(o,d.rgb,d.a); }
        gl_FragColor=vec4(o,1.); }`));
    gl.linkProgram(prog); gl.useProgram(prog);
    const u = n => gl.getUniformLocation(prog, n);
    U = { V: u('V'), M: u('M'), base: u('base'), amb: u('amb'), dim: u('dim') };
    AT = ['p', 'n', 'c', 't'].map(n => gl.getAttribLocation(prog, n));
    const plate = plateMesh();
    pads = surfaces.filter(s => s.id !== 'mfd').map((s, side) => ({ s, side, plate, tex: gl.createTexture(), night: null, V: null }));
  }

  const canvasRect = () => { const sc = scene(); return sc && sc.canvas ? sc.canvas.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }; };

  /* panel units -> clip space: from the cockpit anchor when locked, otherwise from the 4 screen corners */
  function viewMatrix(s, off) {
    if (!aligning && s.a && s.a.length === 4) {
      const sc = scene(), mm = sc && refMatrix(s.a[0][3]), M4 = window.Cesium && Cesium.Matrix4;
      if (!mm || !M4) return null;
      const q = s.a, sub = (a, b) => [0, 1, 2].map(i => a[i] - b[i]);
      const X = [0, 1, 2].map(i => (q[1][i] - q[0][i] + q[2][i] - q[3][i]) / 2 / MW);
      const Y = [0, 1, 2].map(i => (q[3][i] - q[0][i] + q[2][i] - q[1][i]) / 2 / MH);
      let N = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
      const toEye = sub(s.eye || q[0], q[0]), k = Math.hypot(...X) / Math.hypot(...N) * (N[0] * toEye[0] + N[1] * toEye[1] + N[2] * toEye[2] < 0 ? -1 : 1);
      N = N.map(v => v * k);
      const A = [...X, 0, ...Y, 0, ...N, 0, q[0][0], q[0][1], q[0][2], 1];
      const proj = M4.computePerspectiveFieldOfView(sc.camera.frustum.fovy, off.width / off.height, 0.01, 100, new M4());
      const mv = M4.multiply(sc.camera.viewMatrix, mm, new M4());
      return new Float32Array(M4.toArray(M4.multiply(proj, M4.multiply(mv, M4.fromArray(A), new M4()), new M4())));
    }
    const h = homography([[0, 0], [MW, 0], [MW, MH], [0, MH]], s.cur.map(p => [p[0] * window.innerWidth - off.left, p[1] * window.innerHeight - off.top]));
    if (!h) return null;
    const a = 2 / off.width, b = 2 / off.height;
    return new Float32Array([h[0] * a - h[6], h[6] - h[3] * b, 0, h[6], h[1] * a - h[7], h[7] - h[4] * b, 0, h[7], 0, -0.0004, -0.001, 0, h[2] * a - 1, 1 - h[5] * b, 0, 1]);
  }

  /* one colour for every panel: the 787 cockpit grey-blue, or whatever was picked with "Match colour" */
  const COCKPIT = { c: [24 / 255, 38 / 255, 50 / 255], sun: 1 };
  let picking = false, pickAt = null;
  const panelColour = () => cfg.panel || COCKPIT;
  function colourMcp() {          // the MCP script shares its panels, so they get the identical colour
    const mcp = window.g787mcp, col = panelColour();
    if (mcp && mcp.panels) Object.values(mcp.panels).forEach(p => { p.base = col.c; p.sun = col.sun; });
  }
  function readPick() {           // must run straight after GeoFS renders
    const at = pickAt; pickAt = null;
    try {
      const sc = scene(), off = canvasRect(), k = sc.canvas.width / off.width, c = document.createElement('canvas'); c.width = c.height = 5;
      const x2 = c.getContext('2d', { willReadFrequently: true });
      x2.drawImage(sc.canvas, (at[0] - off.left) * k - 2, (at[1] - off.top) * k - 2, 5, 5, 0, 0, 5, 5);
      const d = x2.getImageData(0, 0, 5, 5).data, got = [];
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) got.push([d[i], d[i + 1], d[i + 2]]);
      got.sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
      const med = got[got.length >> 1];
      if (!med) return buildBar('Could not read that spot');
      cfg.panel = { c: med.map(v => v / 255), sun: sunlight() }; save(); colourMcp();
      buildBar('Panel colour set to RGB ' + med.join(', '));
    } catch (e) { console.warn('[787 CDU] colour pick', e); buildBar('Could not read that spot'); }
  }
  window.addEventListener('pointerdown', e => {
    if (!picking || (e.target && e.target.closest && e.target.closest('button'))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    picking = false; pickAt = [e.clientX, e.clientY];
  }, true);

  const padShown = p => cfg.shown && is787() && (aligning || (inCockpit() && !p.s.behind));
  function render() {
    colourMcp();
    if (!gl) return;
    const any = pads.some(padShown) && (cfg.drawKeys || aligning);
    ov.style.display = any ? 'block' : 'none';
    if (!any) { if (!cfg.drawKeys) pads.forEach(p => { p.V = padShown(p) ? viewMatrix(p.s, canvasRect()) : null; }); return; }
    const off = canvasRect(), dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(off.width * dpr), h = Math.round(off.height * dpr);
    if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
    Object.assign(ov.style, { left: off.left + 'px', top: off.top + 'px', width: off.width + 'px', height: off.height + 'px', opacity: aligning ? 0.8 : 1 });
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    const sun = sunlight(), lit = v => 0.14 + 0.86 * v;
    night = sun < 0.35;
    pads.forEach(p => {
      p.V = padShown(p) ? viewMatrix(p.s, off) : null;
      if (!p.V) return;
      const s = p.s, id = 'mfk' + p.side;
      const col = panelColour(), base = col.c.map(v => Math.min(1, v * lit(sun) / lit(col.sun)));
      gl.clear(gl.DEPTH_BUFFER_BIT);
      paintLegends(p);
      gl.uniformMatrix4fv(U.V, false, p.V); gl.uniform3fv(U.base, base); gl.uniform1f(U.amb, lit(sun)); gl.uniform2f(U.dim, MW, MH);
      drawMesh(p.plate, model(0, 0, 0));
      KEYS.forEach(c => drawMesh(keyMesh(c), model(c.x, c.y, flash[id + c.k] > Date.now() ? -5 : 0)));
      drawMesh(knobMesh(), model(KNOB.x, KNOB.y, flash[id + 'CUR'] > Date.now() ? -3 : 0, knobAngle));
      drawMesh(lampMesh(!!execPending), model(167, 553, 2));
    });
  }

  /* ---- input: only presses on a key are taken, so the camera still drags elsewhere ---- */
  const project = (m, off, x, y, z) => { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return w > 0 ? [off.left + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2 * off.width, off.top + (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2 * off.height] : null; };
  function hit(e) {
    if (aligning || (e.target && e.target.closest && e.target.closest('button,input,select,textarea,a,label,[role=button],[style*="999"],.geofs-list,.geofs-ui-bottom'))) return null;
    const off = canvasRect();
    for (const p of pads) {
      if (!p.V || !padShown(p)) continue;
      for (const c of KEYS.concat(KNOB)) {
        const hw = c.r || c.w / 2, hh = c.r || c.h / 2, z = c === KNOB ? 23 : 13;
        const o = project(p.V, off, c.x, c.y, z), u = project(p.V, off, c.x + hw, c.y, z), v = project(p.V, off, c.x, c.y + hh, z);
        if (!o || !u || !v) continue;
        const ux = u[0] - o[0], uy = u[1] - o[1], vx = v[0] - o[0], vy = v[1] - o[1], det = ux * vy - uy * vx, dx = e.clientX - o[0], dy = e.clientY - o[1];
        const a = (dx * vy - dy * vx) / det, b = (dy * ux - dx * uy) / det;
        if (c.r ? Math.hypot(a, b) <= 1.12 : Math.abs(a) <= 1.08 && Math.abs(b) <= 1.1) return { p, c, a, b };
      }
    }
    return null;
  }
  const after = () => { share(); save(); drawAll(); render(); setTimeout(() => { drawAll(); render(); }, 180); };
  function act(side, k, fn) { flash['mfk' + side + k] = Date.now() + 140; try { fn(); } catch (e) { console.error('[787 CDU]', e); } after(); }
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  let grab = null, clrTimer = 0;
  window.addEventListener('pointerdown', e => {
    const h = hit(e); if (!h) return;
    swallow(e);
    const side = h.p.side;
    if (h.c === KNOB) { grab = { side, x: e.clientX, dir: h.a < 0 ? -1 : 1, push: Math.hypot(h.a, h.b) < 0.55, moved: false }; return; }
    act(side, h.c.k, () => press(side, h.c.k));
    if (h.c.k === 'CLR') clrTimer = setTimeout(() => { cdu[side].scratch = ''; after(); }, 700);
  }, true);
  window.addEventListener('pointermove', e => {
    if (!grab) return;
    swallow(e);
    const n = Math.trunc((e.clientX - grab.x) / 14);
    if (n) { grab.moved = true; grab.x += n * 14; turnCursor(grab.side, n); after(); }
  }, true);
  const release = e => {
    clearTimeout(clrTimer);
    const k = grab; grab = null;
    if (!k || k.moved || e.type !== 'pointerup') return;
    if (k.push) act(k.side, 'CUR', () => selectCursor(k.side)); else { turnCursor(k.side, k.dir); after(); }
  };
  window.addEventListener('pointerup', release, true); window.addEventListener('pointercancel', release, true);
  ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'].forEach(n => window.addEventListener(n, e => { if (hit(e)) swallow(e); }, true));
  window.addEventListener('wheel', e => { const h = hit(e); if (h && h.c === KNOB) { swallow(e); turnCursor(h.p.side, e.deltaY < 0 ? 1 : -1); after(); } }, { capture: true, passive: false });

  /* ================= setup bar ================= */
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
      add(cfg.drawKeys ? 'Keypads: 3D' : 'Keypads: hidden', () => { cfg.drawKeys = !cfg.drawKeys; save(); drawAll(); buildBar(); });
      add('Match colour', () => { picking = true; buildBar('Now click a bare part of the cockpit panel'); });
      add('Default colour', () => { delete cfg.panel; picking = false; save(); colourMcp(); buildBar('Cockpit grey-blue restored'); });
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
    if (sc && !hooked) { sc.postRender.addEventListener(() => { try { track(); render(); if (pickAt) readPick(); } catch (e) { console.error('[787 CDU]', e); } }); hooked = true; }
    bar.style.display = cfg.shown && is787() ? 'flex' : 'none';
    drawAll(); surfaces.forEach(place); if (!hooked || !is787()) render();
  }, 500);
  buildBar(); drawAll();
  window.g787cdu = { F, cdu, press, surfaces, redraw: drawAll, force(v) { cfg.force = !!v; save(); } };
  console.log('[787 CDU] ready');
})();
