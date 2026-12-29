// ==UserScript==
// @name         GeoFS 787 Overhead Overlay
// @namespace    geofs-787-overhead
// @version      3.1.0
// @description  Cockpit-locked interactive 787 overhead. Works with the 787 Glass Cockpit, 787 CDU and Lights Lite.
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @match        https://*.geo-fs.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
/* Setup: cockpit view, look up, "787 OVHD" > Align, drag dots 1-4 onto the overhead panel corners, Lock.
 * Left-click / wheel down: next position. Right-click / wheel up: previous. Ctrl+Alt+O: show / hide. */
(function () {
  'use strict';
  if (window.__g787ovhd) return;
  window.__g787ovhd = true;

  let H = 1200;
  const W = 1000, KEY = 'g787-ovhd-v4', CAP = 223000;          // fuel capacity, lb
  const inst = () => window.geofs && geofs.aircraft && geofs.aircraft.instance;
  const vals = () => (window.geofs && geofs.animation && geofs.animation.values) || {};
  const is787 = () => { const a = inst() || {}; return /787|dreamliner|b78/i.test([(a.aircraftRecord || {}).name, (a.definition || {}).name].join(' ')); };
  const ground = () => !!(inst() && inst().groundContact);
  const cockpit = () => { try { return geofs.camera.currentModeName === 'cockpit'; } catch (e) { return false; } };
  let cfg = { shown: false, corners: null, anchor: null, fastIrs: true };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(KEY))); } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} };

  /* ---------------- controls (layout follows the real 787 overhead) ---------------- */
  const C = {}, frames = [];
  const sec = (col, y, h, title) => frames.push([col * 250 + 4, y, 242, h, title]);
  const add = (type, id, col, x, y, label, x2) => { C[id] = { type, id, x: col * 250 + x, y, label, x2 }; };
  const K = (...a) => add('k', ...a), S = (...a) => add('s', ...a), T = (...a) => add('t', ...a), P = (...a) => add('p', ...a), G = (...a) => add('g', ...a);
  const OA = ['OFF', 'AUTO', 'ON'], OO = ['OFF', 'ON'], WIP = ['OFF', 'INT', 'LOW', 'HIGH'], TMP = ['COOL', 'AUTO', 'WARM'];

  sec(0, 4, 148, 'FLIGHT CONTROL SURFACES'); G('tail', 0, 60, 92, 'TAIL', 'NORM'); G('wings', 0, 185, 92, 'WINGS', 'NORM');
  sec(0, 156, 174, 'PEDESTAL / GROUND (SIM)');
  T('fcL', 0, 32, 235, 'CTL L', ['CUTOFF', 'RUN']); T('fcR', 0, 90, 235, 'CTL R', ['CUTOFF', 'RUN']);
  P('fuelUp', 0, 150, 225, 'FUEL +5t'); P('fuelDn', 0, 210, 225, 'FUEL -5t'); P('irsMode', 0, 150, 298, 'IRS SPEED'); P('cold', 0, 210, 298, 'COLD/DARK');
  sec(0, 334, 186, 'IRS'); K('hdgRef', 0, 34, 412, 'HDG REF', 'TRUE'); S('irsL', 0, 100, 415, 'LEFT', OO); S('irsR', 0, 200, 415, 'RIGHT', OO);
  sec(0, 524, 86, 'PRIMARY FLT COMPUTERS'); G('pfc', 0, 125, 575, '', 'DISC');
  sec(0, 614, 396, 'ELECTRICAL');
  K('bat', 0, 55, 668, 'BATTERY', 'OFF'); S('apu', 0, 190, 680, 'APU', ['OFF', 'ON', 'START']);
  K('apuGenL', 0, 55, 763, 'APU GEN L', 'OFF'); K('apuGenR', 0, 190, 763, 'APU GEN R', 'OFF');
  K('extFwd', 0, 55, 835, 'FWD EXT PWR', 'AVAIL'); K('extAft', 0, 190, 835, 'AFT EXT PWR', 'AVAIL');
  ['L1', 'L2', 'R1', 'R2'].forEach((s, i) => { K('gen' + s, 0, 40 + i * 57, 905, 'GEN ' + s, 'OFF'); G('drv' + s, 0, 40 + i * 57, 975, '', 'DRIVE'); });
  sec(0, 1014, 182, 'L WIPER / HUD'); S('wipL', 0, 80, 1105, '', WIP); S('hudL', 0, 195, 1105, 'HUD BRT', ['25', '50', '75', '100']);

  sec(1, 4, 126, 'BATTERY'); P('battTest', 1, 45, 80, 'TEST'); K('towing', 1, 200, 80, 'TOWING PWR', 'ON BAT');
  sec(1, 134, 206, 'FLIGHT DECK'); K('fdDoor', 1, 60, 192, 'FD DOOR PWR', 'OFF');
  G('emer', 1, 55, 290, 'EMER LTS', ['OFF', 'ARMED', 'ON']); T('serv', 1, 130, 285, 'SERV INTPH', OO); G('oxy', 1, 205, 290, 'PASS OXYGEN', 'ON');
  sec(1, 344, 216, 'WINDOW HEAT'); K('bkL', 1, 85, 405, 'BACKUP L', 'OFF'); K('bkR', 1, 165, 405, 'BACKUP R', 'OFF');
  ['whLs', 'whLf', 'whRf', 'whRs'].forEach((id, i) => K(id, 1, 38 + i * 58, 500, ['L SIDE', 'L FWD', 'R FWD', 'R SIDE'][i], 'INOP'));
  sec(1, 564, 86, 'RAM AIR TURBINE'); G('rat', 1, 125, 616, '', 'UNLKD');
  sec(1, 654, 246, 'HYDRAULIC'); K('hydL', 1, 32, 718, 'L ENG', 'FAULT'); K('hydR', 1, 218, 718, 'R ENG', 'FAULT');
  S('c1', 1, 97, 755, 'C1', OA); S('c2', 1, 160, 835, 'C2', OA); S('demL', 1, 45, 840, 'L ELEC', OA); S('demR', 1, 208, 840, 'R ELEC', OA);
  sec(1, 904, 108, 'PASS SIGNS'); P('chime', 1, 55, 965, 'CABIN CHIME'); S('belts', 1, 170, 975, 'SEAT BELTS', OA);
  sec(1, 1016, 180, 'LIGHTING / LANDING');
  S('dome', 1, 40, 1060, '', ['0', '25', '50', '75', '100']); K('storm', 1, 125, 1052, 'STORM', ''); S('brt', 1, 208, 1060, '', ['25', '50', '75', '100']);
  T('ldgL', 1, 55, 1145, 'LEFT', OO); T('ldgN', 1, 125, 1152, 'NOSE', OO); T('ldgR', 1, 195, 1145, 'RIGHT', OO);

  sec(2, 4, 146, 'GND TEST / CVR'); S('gndTest', 2, 70, 100, '', ['LOAD', 'NORM', 'ENABLE']); P('cvrT', 2, 165, 90, 'CVR TEST'); P('cvrE', 2, 215, 90, 'ERASE');
  sec(2, 154, 206, 'CARGO FIRE'); K('armF', 2, 130, 215, 'FWD ARM', 'FWD'); K('armA', 2, 200, 215, 'AFT ARM', 'AFT'); P('ftest', 2, 122, 305, 'FIRE TEST'); G('disch', 2, 195, 310, 'DISCH', 'DISCH');
  sec(2, 364, 196, 'ENGINE'); K('eecL', 2, 45, 420, 'L EEC', 'ALTN'); K('eecR', 2, 205, 420, 'R EEC', 'ALTN'); S('startL', 2, 65, 510, 'L START', ['NORM', 'START']); S('startR', 2, 185, 510, 'R START', ['NORM', 'START']);
  sec(2, 564, 96, 'FUEL JETTISON'); G('nozL', 2, 45, 620, 'NOZ L', 'VALVE'); G('nozR', 2, 105, 620, 'NOZ R', 'VALVE'); K('jetArm', 2, 200, 620, 'ARM', 'ARMED');
  sec(2, 664, 236, 'FUEL');
  K('pLf', 2, 32, 718, 'L FWD', 'PRESS'); K('pLa', 2, 32, 785, 'L AFT', 'PRESS'); K('pRf', 2, 218, 718, 'R FWD', 'PRESS'); K('pRa', 2, 218, 785, 'R AFT', 'PRESS');
  K('xfeed', 2, 125, 718, 'CROSSFEED', 'VALVE'); K('pCl', 2, 96, 785, 'CTR L', 'PRESS'); K('pCr', 2, 154, 785, 'CTR R', 'PRESS'); K('bal', 2, 125, 846, 'BALANCE', 'FAULT');
  sec(2, 904, 108, 'ANTI-ICE'); S('aiW', 2, 45, 975, 'WING', OA); S('aiL', 2, 125, 975, 'ENG L', OA); S('aiR', 2, 208, 975, 'ENG R', OA);
  sec(2, 1016, 180, 'EXTERIOR LIGHTS');
  ['beacon', 'navl', 'logo', 'wing'].forEach((id, i) => K(id, 2, 40 + i * 57, 1062, ['BEACON', 'NAV', 'LOGO', 'WING'][i], ''));
  T('rwyL', 2, 35, 1145, 'RWY L', OO); T('rwyR', 2, 90, 1145, 'RWY R', OO); T('taxi', 2, 155, 1145, 'TAXI', OO); T('strobe', 2, 213, 1145, 'STROBE', OO);

  sec(3, 4, 326, 'ELT / CARGO TEMP'); T('elt', 3, 130, 85, 'ELT', ['RESET', 'ARMED', 'ON']); K('humid', 3, 200, 85, 'HUMID', '');
  S('cFlow', 3, 50, 210, 'FWD FLOW', ['LOW', 'HIGH']); S('cTemp', 3, 140, 220, 'FWD A/C', ['OFF', 'COOL', 'MID', 'WARM']); K('bulk', 3, 221, 215, 'BULK', 'OFF');
  sec(3, 334, 466, 'AIR CONDITIONING');
  K('eqF', 3, 32, 388, 'EQP FWD', 'OVRD'); K('eqA', 3, 88, 388, 'AFT', 'OVRD'); K('recirc', 3, 158, 388, 'RECIRC UP', 'OFF'); K('recircL', 3, 216, 388, 'LOWER', 'OFF');
  S('temp', 3, 55, 485, 'FLT DECK', TMP); P('airReset', 3, 125, 485, 'RESET'); S('cabT', 3, 195, 485, 'CABIN', TMP);
  K('packL', 3, 32, 575, 'L PACK', 'OFF'); K('trimL', 3, 98, 575, 'TRIM L', 'FAULT'); K('trimR', 3, 154, 575, 'TRIM R', 'FAULT'); K('packR', 3, 218, 575, 'R PACK', 'OFF');
  G('vent', 3, 125, 675, 'VENTILATION', 'ALTN');
  sec(3, 804, 392, 'PRESSURIZATION / R WIPER');
  K('ofF', 3, 60, 865, 'OUTFLOW FWD', 'MAN'); K('ofA', 3, 150, 865, 'AFT', 'MAN'); T('manF', 3, 60, 960, 'MAN FWD', ['OPEN', 'CLOSE']); T('manA', 3, 150, 960, 'MAN AFT', ['OPEN', 'CLOSE']);
  S('ldgAlt', 3, 207, 1120, 'LDG ALT', ['AUTO', '0', '2000', '4000', '6000', '8000']); S('wipR', 3, 70, 1120, 'R WIPER', WIP);

  /* ---------------- state ---------------- */
  const PUMPS = ['pLf', 'pLa', 'pRf', 'pRa', 'pCl', 'pCr'], GENS = ['L1', 'L2', 'R1', 'R2'];
  let st = {}, eng, apu = 0, apuOn = false, irs, guard = {}, expect = null, was = null, testT = 0;
  function preset(ready) {
    Object.values(C).forEach(c => { st[c.id] = c.type === 's' || c.type === 't' || (c.type === 'g' && Array.isArray(c.x2)) ? c.x2[0] : false; });
    ['apuGenL', 'apuGenR', 'genL1', 'genL2', 'genR1', 'genR2', 'eqF', 'eqA', 'recirc', 'recircL', 'trimL', 'trimR', 'vent', 'ofF', 'ofA', 'fdDoor'].forEach(i => { st[i] = true; });
    Object.assign(st, { gndTest: 'NORM', elt: 'ARMED', hudL: '75', dome: '25', brt: '75', temp: 'AUTO', cabT: 'AUTO' });
    if (ready) {
      ['bat', 'whLs', 'whLf', 'whRf', 'whRs', 'bkL', 'bkR', 'hydL', 'hydR', 'packL', 'packR', 'beacon', 'navl'].concat(PUMPS).forEach(i => { st[i] = true; });
      Object.assign(st, { irsL: 'ON', irsR: 'ON', emer: 'ARMED', belts: 'AUTO', c1: 'AUTO', c2: 'AUTO', demL: 'AUTO', demR: 'AUTO', aiW: 'AUTO', aiL: 'AUTO', aiR: 'AUTO', fcL: 'RUN', fcR: 'RUN', strobe: 'ON' });
    }
    eng = [0, 1].map(() => ({ n2: ready ? 62 : 0, run: ready }));
    apu = 0; apuOn = false; irs = [0, 1].map(() => ({ t: ready ? 0 : null, ok: ready })); guard = {};
  }

  const engAny = () => eng[0].run || eng[1].run;
  const apuRun = () => apu >= 1 && apuOn;
  const busL = () => (eng[0].run && ((st.genL1 && !st.drvL1) || (st.genL2 && !st.drvL2))) || (apuRun() && st.apuGenL) || (ground() && st.extFwd) || (eng[1].run && ((st.genR1 && !st.drvR1) || (st.genR2 && !st.drvR2)));
  const busR = () => (eng[1].run && ((st.genR1 && !st.drvR1) || (st.genR2 && !st.drvR2))) || (apuRun() && st.apuGenR) || (ground() && st.extAft) || (eng[0].run && ((st.genL1 && !st.drvL1) || (st.genL2 && !st.drvL2)));
  const ac = () => busL() || busR();
  const live = () => st.bat || ac();

  function toast(text) {                       // the glass cockpit copies .oh-popup text to the EICAS
    const d = document.createElement('div');
    d.className = 'oh-popup'; d.textContent = text;
    d.style.cssText = 'position:fixed;left:50%;top:12%;transform:translateX(-50%);z-index:999999;background:#000d;color:#ffae1a;padding:5px 12px;font:13px Arial;pointer-events:none';
    document.body.appendChild(d); setTimeout(() => d.remove(), 2200);
  }
  function setEngines(on) {
    const a = inst(), fn = a && a[on ? 'startEngine' : 'stopEngine'];
    if (!!vals().enginesOn === on) return;
    expect = on;
    if (typeof fn === 'function') fn.call(a); else toast('USE E KEY TO ' + (on ? 'START' : 'STOP') + ' ENGINES');
  }
  function chime() {
    try {
      const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
      o.frequency.value = 660; g.gain.setValueAtTime(0.15, 0); g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 1);
      o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 1); o.onended = () => a.close();
    } catch (e) {}
  }

  /* ---------------- fuel (shares the gfl_fuel2 record read by EICAS and CDU) ---------------- */
  let fuel = 90000, fuelMine = true;           // lb
  function readFuel() {
    try {
      const f = JSON.parse(localStorage.getItem('gfl_fuel2'));
      fuelMine = !f || f.by === 'ovhd';
      if (f && isFinite(f.left)) fuel = f.left;
    } catch (e) {}
  }
  const writeFuel = () => { const mine = fuel; readFuel(); if (fuelMine) try { fuel = mine; localStorage.setItem('gfl_fuel2', JSON.stringify({ left: fuel, cap: CAP, cruise: 16000, speed: 490, by: 'ovhd' })); } catch (e) {} };
  function tanks() { const m = 0.28 * CAP, c = Math.max(0, fuel - 2 * m); return [(fuel - c) / 2, c, (fuel - c) / 2]; }
  const jettisoning = () => !ground() && st.jetArm && (st.nozL || st.nozR) && fuel > 25000;

  /* ---------------- Lights Lite ---------------- */
  const sent = {};
  let base787 = null, layKey = '';
  const GROUPS = { landing: ['ldgL', 'ldgN', 'ldgR'], turnoff: ['rwyL', 'rwyR'], taxi: ['taxi'], strobe: ['strobe'], beacon: ['beacon'], nav: ['navl'] };
  const isOn = id => st[id] === true || st[id] === 'ON';
  const setSw = (id, v) => { st[id] = C[id].type === 't' ? (v ? 'ON' : 'OFF') : v; };
  function lights() {
    const L = window.geofsLightsLite;
    if (!L) return;
    Object.entries(GROUPS).forEach(([g, ids]) => {
      const now = L.settings.switches[g] !== false;
      if (sent[g] === undefined || now !== sent[g]) ids.forEach(i => setSw(i, now));   // changed by its own panel / binds
      const want = !!live() && ids.some(isOn);
      if (now !== want && sent[g] !== undefined && now === sent[g]) L.toggleSwitch(g);
      sent[g] = sent[g] === undefined ? now : L.settings.switches[g] !== false;
    });
    try {   // separate L / nose / R landing and L / R turnoff beams
      const id = String(inst().id), per = L.settings.perAircraft;
      if (!base787 || base787.id !== id) { delete per[id]; base787 = L.currentLayout(); layKey = ''; }
      const key = ['ldgL', 'ldgN', 'ldgR', 'rwyL', 'rwyR'].map(i => +isOn(i)).join('');
      if (key === layKey) return;
      layKey = key;
      const lamps = [];
      base787.lamps.forEach(l => {
        if (l.type !== 'landing' && l.type !== 'turnoff') return lamps.push(l);
        (l.mirror ? [-1, 1] : [Math.sign(l.x) || 0]).forEach(s => {
          const sw = !s ? 'ldgN' : l.type === 'landing' ? (s < 0 ? 'ldgL' : 'ldgR') : (s < 0 ? 'rwyL' : 'rwyR');
          if (isOn(sw)) lamps.push(Object.assign({}, l, { mirror: false, x: s * Math.abs(l.x), yaw: l.mirror ? s * (l.yaw || 0) : l.yaw }));
        });
      });
      const nose = base787.lamps.find(l => l.type === 'taxi');
      if (nose && isOn('ldgN')) lamps.push({ type: 'landing', x: 0, y: nose.y, z: nose.z, tilt: -3 });
      per[id] = { lamps, headlightIntensity: base787.headlightIntensity };
    } catch (e) {}
  }

  /* ---------------- CDU checklist ticks ---------------- */
  const CHK = {
    'NORM:BEFORE_START:1': () => st.belts !== 'OFF', 'NORM:BEFORE_START:6': () => st.beacon,
    'NORM:SHUTDOWN:1': () => !PUMPS.some(i => st[i]), 'NORM:SHUTDOWN:4': () => st.fcL === 'CUTOFF' && st.fcR === 'CUTOFF',
    'NORM:SECURE:0': () => st.irsL === 'OFF' && st.irsR === 'OFF', 'NORM:SECURE:1': () => st.emer === 'OFF', 'NORM:SECURE:2': () => !st.packL && !st.packR
  };
  const chkWas = {};
  function checklists() {
    let dirtyCdu = false;
    Object.entries(CHK).forEach(([k, f]) => {
      const v = !!f();
      if (window.g787cdu && chkWas[k] !== undefined && v !== chkWas[k]) { g787cdu.F.chkDone[k] = v; dirtyCdu = true; }
      chkWas[k] = v;
    });
    if (dirtyCdu) g787cdu.redraw();
  }

  /* ---------------- systems ---------------- */
  function step(dt) {
    const run = !!vals().enginesOn;
    if (run !== was) {
      if (run !== expect) { eng.forEach(e => { e.run = run; e.n2 = run ? 62 : 0; }); st.fcL = st.fcR = run ? 'RUN' : 'CUTOFF'; }
      was = run; expect = null;
    }
    // APU: about 45 s to start, 15 s to run down
    if (!st.bat && !ac()) apuOn = false;
    apu = apuOn ? Math.min(1, apu + dt / 45) : Math.max(0, apu - dt / 15);
    // IRS: stationary alignment, 90 s (fast) or 7 min (real)
    ['irsL', 'irsR'].forEach((id, i) => {
      const r = irs[i];
      if (st[id] === 'OFF' || !live()) { r.t = null; r.ok = false; return; }
      if (r.ok) return;
      if (r.t === null) r.t = cfg.fastIrs ? 90 : 420;
      const moving = !ground() || (+vals().groundSpeedKnt || +vals().kias || 0) > 3;
      if (moving) { r.t = cfg.fastIrs ? 90 : 420; return; }
      r.t -= dt;
      if (r.t <= 0) {
        r.ok = true;
        const c = window.g787cdu, l = inst().llaLocation;
        if (c && !c.F.irs && l) { c.F.irs = { lat: l[0], lon: l[1] }; c.redraw(); }
      }
    });
    // autostart: START motors the engine, FUEL CTL RUN lights it off, selector springs back
    ['L', 'R'].forEach((s, i) => {
      const e = eng[i], rl = st['fc' + s] === 'RUN';
      if (e.run) { if (!rl || fuel <= 0) { e.run = false; if (!engAny()) setEngines(false); } return; }
      const crank = st['start' + s] === 'START' && ac();
      const target = crank ? (rl && fuel > 0 ? 64 : 24) : 0;
      e.n2 += Math.max(-dt * 4, Math.min(dt * (e.n2 < 24 ? 2 : 1.5), target - e.n2));
      if (e.n2 >= 50 && rl) st['start' + s] = 'NORM';
      if (e.n2 >= 50 && rl && !crank) e.n2 += dt * 4 + dt * 1.5;
      if (e.n2 >= 60 && rl) { e.run = true; e.n2 = 62; setEngines(true); toast('ENGINE ' + s + ' RUNNING'); }
    });
    // fuel burn, lb
    const thr = +vals().throttle || 0;
    let kgh = (apu > 0.3 ? 220 : 0) + eng.reduce((a, e) => a + (e.run ? 650 + 7500 * thr * thr : 0), 0) + (jettisoning() ? 140000 : 0);
    if (fuelMine) fuel = Math.max(0, fuel - kgh * 2.20462 * dt / 3600); else readFuel();
  }
  function cautions() {
    if (!live()) return [];
    const m = [], run = engAny(), t = tanks();
    eng.forEach((e, i) => { if (!e.run && e.n2 > 1) m.push('ENG ' + 'LR'[i] + ' START N2 ' + Math.round(e.n2) + '%'); });
    if (!ac()) m.push('MAIN BATTERY DISCHARGE');
    if (apu > 0) m.push(apuRun() ? 'APU RUNNING' : apuOn ? 'APU START ' + Math.round(apu * 100) + '%' : 'APU SHUTDOWN');
    irs.forEach((r, i) => { if (!r.ok) m.push(r.t === null ? 'IRS ' + 'LR'[i] + ' OFF' : 'IRS ' + 'LR'[i] + ' ALIGN ' + Math.ceil(r.t / 60) + ' MIN'); });
    if (run && (!st.hydL || !st.hydR)) m.push('HYD PRESS ENG');
    if (run && PUMPS.slice(0, 4).some(i => !st[i])) m.push('FUEL PUMP L/R');
    if (run && t[1] > 2000 && !(st.pCl && st.pCr)) m.push('FUEL IN CENTER');
    if (jettisoning()) m.push('FUEL JETTISON MAIN');
    if (run && (!st.packL || !st.packR)) m.push('PACK OFF');
    if (run && ['whLs', 'whLf', 'whRf', 'whRs'].some(i => !st[i])) m.push('HEAT WINDOW');
    if (st.pfc) m.push('PRI FLIGHT COMPUTERS');
    if (st.emer !== 'ARMED') m.push('EMER LIGHTS');
    if (st.oxy) m.push('PASS OXYGEN ON');
    if (GENS.some(x => st['drv' + x])) m.push('ELEC GEN DRIVE');
    [['tail', 'PRI FLT CTRL TAIL'], ['wings', 'PRI FLT CTRL WING'], ['towing', 'TOWING POWER ON'], ['disch', 'CARGO BTL DISCH']].forEach(([i, t]) => { if (st[i]) m.push(t); });
    if (!st.fdDoor) m.push('FLT DECK DOOR OFF');
    if (st.eecL || st.eecR) m.push('ENG EEC MODE');
    if (!st.ofF || !st.ofA) m.push('OUTFLOW VALVE MAN');
    if (st.elt === 'ON') m.push('ELT ON');
    if (st.gndTest !== 'NORM') m.push('GND TEST ' + st.gndTest);
    return m;
  }

  /* ---------------- input ---------------- */
  function press(c, back) {
    const id = c.id;
    if (/^fc/.test(id) && !ground() && st[id] === 'RUN' && !(guard[id] > Date.now())) { guard[id] = Date.now() + 3000; return toast('IN FLIGHT: CLICK AGAIN TO CUTOFF'); }
    if (c.type === 'p') {
      if (id === 'chime' && live()) chime();
      if (id === 'battTest') toast(st.bat ? 'BATTERY TEST OK' : 'BATTERY OFF');
      if (id === 'cvrT' && live()) { chime(); toast('CVR TEST OK'); }
      if (id === 'cvrE') toast(ground() && live() ? 'CVR ERASED' : 'CVR ERASE INHIBITED');
      if (id === 'airReset' && live()) toast('AIR COND RESET');
      if (id === 'ftest' && live()) { testT = Date.now() + 3000; chime(); }
      if (id === 'irsMode') { cfg.fastIrs = !cfg.fastIrs; save(); toast('IRS ALIGN ' + (cfg.fastIrs ? '90 SEC' : '7 MIN')); }
      if (id === 'cold') { if (!ground()) return toast('GROUND ONLY'); preset(false); setEngines(false); }
      if (id.startsWith('fuel')) {
        if (!ground() || !fuelMine) return toast(fuelMine ? 'REFUEL ON GROUND ONLY' : 'USE YOUR FUEL MOD');
        fuel = Math.max(0, Math.min(CAP, fuel + (id === 'fuelUp' ? 11023 : -11023))); writeFuel();
        toast('FUEL ' + (fuel / 2204.62).toFixed(1) + ' T');
      }
      return;
    }
    if (c.type === 'g' && !(guard[id] > Date.now())) { guard[id] = Date.now() + 5000; return; }   // lift the guard first
    if (c.type === 'k' || (c.type === 'g' && !Array.isArray(c.x2))) {
      if (id.startsWith('ext') && !ground()) return toast('EXT POWER NOT AVAILABLE');
      if (id === 'disch' && !(st.armF || st.armA)) return toast('ARM CARGO FIRE FIRST');
      st[id] = !st[id];
    } else {
      const p = c.x2, i = p.indexOf(st[id]);
      st[id] = p[p.length === 2 ? 1 - i : Math.max(0, Math.min(p.length - 1, i + (back ? -1 : 1)))];
      if (id === 'apu') {
        if (st.apu === 'OFF') apuOn = false;
        if (st.apu === 'START') {
          if (st.bat) apuOn = true; else toast('BATTERY OFF');
          setTimeout(() => { if (st.apu === 'START') st.apu = 'ON'; dirty = true; }, 800);
        }
      }
    }
    lights(); checklists();
  }

  /* ---------------- decal texture: legends, lamps, segment screens (unlit, so it glows) ---------------- */
  const cv = document.createElement('canvas'), g = cv.getContext('2d'), anim = {}, cov = {}, pushT = {};
  cv.width = 2000;
  let dirty = true;
  const text = (s, x, y, size, col) => { g.font = 'bold ' + size + 'px "Futura Condensed","Arial Narrow",Arial'; g.textAlign = 'center'; g.fillStyle = col; g.shadowColor = col; g.shadowBlur = 2; g.fillText(s, x, y); g.shadowBlur = 0; };
  const line = (a, b, c, d, col, w) => { g.strokeStyle = col; g.lineWidth = w || 2; g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); };

  // 14-segment "microwave" characters. Segments: a-f outer, g/h middle, i-n diagonals and centre verticals
  const SEG = { a: [0, 0, 10, 0], b: [10, 0, 10, 8], c: [10, 8, 10, 16], d: [0, 16, 10, 16], e: [0, 8, 0, 16], f: [0, 0, 0, 8], g: [0, 8, 5, 8], h: [5, 8, 10, 8], i: [0, 0, 5, 8], j: [5, 0, 5, 8], k: [10, 0, 5, 8], l: [0, 16, 5, 8], m: [5, 8, 5, 16], n: [10, 16, 5, 8] };
  const CH = { 0: 'abcdef', 1: 'bc', 2: 'abhged', 3: 'abhcd', 4: 'fghbc', 5: 'afghcd', 6: 'afedchg', 7: 'abc', 8: 'abcdefgh', 9: 'abcdfgh', A: 'abcefgh', D: 'abcdjm', E: 'adefg', F: 'aefg', G: 'acdefh', H: 'bcefgh', I: 'adjm', L: 'def', M: 'bcefik', N: 'bcefin', O: 'abcdef', P: 'abefgh', R: 'abefghn', S: 'afghcd', T: 'ajm', U: 'bcdef', V: 'efkl', W: 'bcefln', '-': 'gh', '%': 'kl', ' ': '' };
  function seg(str, x, y, w, h, col) {
    g.fillStyle = '#000'; g.fillRect(x - w / 2, y - h / 2, w, h);
    const chars = String(str).split(''), n = chars.reduce((a, c) => a + (c === ':' || c === '.' ? 0.4 : 1), 0);
    const s = Math.min((w - 8) / (Math.max(n, 1) * 13.5), (h - 6) / 17);
    let cx = x - n * 13.5 * s / 2 + 1.5 * s;
    const top = y - 8 * s;
    chars.forEach(c => {
      if (c === ':' || c === '.') { g.fillStyle = col; (c === ':' ? [4, 12] : [15]).forEach(d => g.fillRect(cx + s, top + d * s, 2 * s, 2 * s)); cx += 5.4 * s; return; }
      Object.entries(SEG).forEach(([k, [a, b, d, e]]) => {
        const lit = (CH[c] || '').includes(k), px = v => cx + v * s;
        const X1 = px(a) + (16 - b) * 0.12 * s, Y1 = top + b * s, X2 = px(d) + (16 - e) * 0.12 * s, Y2 = top + e * s;
        const len = Math.hypot(X2 - X1, Y2 - Y1) || 1, ux = (X2 - X1) / len, uy = (Y2 - Y1) / len, t = 0.95 * s;
        g.fillStyle = lit ? col : 'rgba(90,120,130,.13)'; g.shadowColor = col; g.shadowBlur = lit ? 4 : 0;
        g.beginPath(); g.moveTo(X1 + ux * s * 0.3, Y1 + uy * s * 0.3);          // pointed ends
        [[t, -t], [len - t, -t], [len - s * 0.3, 0], [len - t, t], [t, t]].forEach(([p, q]) => g.lineTo(X1 + ux * p - uy * q, Y1 + uy * p + ux * q));
        g.fill(); g.shadowBlur = 0;
      });
      cx += 13.5 * s;
    });
  }
  const irsStr = i => { const r = irs[i]; return !live() ? '' : r.ok ? 'NAV' : r.t === null ? 'OFF' : Math.floor(r.t / 60) + ':' + String(Math.ceil(r.t % 60) % 60).padStart(2, '0'); };
  const kg = lb => (live() ? String(Math.round(lb / 2.20462)) : '');
  const SCREENS = [   // x, y, w, h, value, colour, caption
    [100, 488, 76, 32, () => irsStr(0), () => (irs[0].ok ? '#3dff7a' : '#ffb21e'), 'STATUS L'],
    [200, 488, 76, 32, () => irsStr(1), () => (irs[1].ok ? '#3dff7a' : '#ffb21e'), 'STATUS R'],
    [122, 715, 66, 30, () => (live() ? Math.round(apu * 100) + '%' : ''), () => '#35e8ff', 'APU RPM'],
    [375, 80, 70, 28, () => (st.bat || ac() ? (ac() ? 'HIGH' : 'MED') : ''), () => '#3dff7a', 'CHARGE'],
    [625, 420, 90, 30, () => (live() ? Math.round(eng[0].n2) + ' ' + Math.round(eng[1].n2) : ''), () => '#35e8ff', 'N2  L   R'],
    [545, 878, 74, 28, () => kg(tanks()[0]), () => '#35e8ff', 'L KG'], [625, 878, 74, 28, () => kg(tanks()[1]), () => '#35e8ff', 'CTR KG'], [705, 878, 74, 28, () => kg(tanks()[2]), () => '#35e8ff', 'R KG'],
    [875, 735, 150, 32, () => (live() ? 'TOTAL ' + kg(fuel) : ''), () => '#35e8ff', 'FUEL'],
    [875, 1035, 90, 30, () => (live() ? (st.ldgAlt === 'AUTO' ? 'AUTO' : st.ldgAlt) : ''), () => '#35e8ff', 'LDG ALT']
  ];
  // open up each section so that no title or label collides; screens move with their section
  (function reflow() {
    const up = c => (c.type === 't' ? 55 : c.type === 'p' ? 33 : c.type === 's' || Array.isArray(c.x2) ? 62 : 41);
    const items = Object.values(C).map(c => ({ o: c, x: c.x, y: c.y, up: up(c), set: v => { c.y = v; } }))
      .concat(SCREENS.map(a => ({ x: a[0], y: a[1], up: a[3] / 2 + 13, set: v => { a[1] = v; } })));
    [0, 1, 2, 3].forEach(col => {
      let off = 0;
      frames.filter(f => Math.floor(f[0] / 250) === col).forEach(f => {
        const y0 = f[1], mine = items.filter(i => Math.floor(i.x / 250) === col && i.y >= y0 && i.y < y0 + f[3] + 4);
        f[1] += off;
        const need = Math.max(0, ...mine.map(i => y0 + 19 - (i.y - i.up)));
        mine.forEach(i => i.set(i.y + off + need));
        f[3] += need; off += need;
      });
    });
    H = Math.ceil(Math.max(...frames.map(f => f[1] + f[3]))) + 4;
    frames.forEach(f => { if (!frames.some(o => o !== f && o[0] === f[0] && o[1] > f[1])) f[3] = H - 4 - f[1]; });
    cv.height = H * 2;
  })();
  const isLit = id => st[id] === true;
  function lamps(c) {
    const id = c.id, on = !!st[id], p = ac(), run = engAny();
    let top = on ? 'ON' : '', low = false;
    if (/^(bat|apuGen|fdDoor|bulk)/.test(id)) low = !on;
    else if (id === 'bal') low = false;
    else if (/^gen/.test(id)) low = !on || !eng[id[3] === 'L' ? 0 : 1].run;
    else if (/^drv/.test(id)) { top = ''; low = on || !eng[id[3] === 'L' ? 0 : 1].run; }
    else if (/^ext/.test(id)) low = !on && ground();
    else if (PUMPS.includes(id)) low = !on || !p || (id[1] === 'C' && tanks()[1] < 100);
    else if (/^(wh|trim)/.test(id)) low = !on || !p;
    else if (/^hyd/.test(id)) low = !on || !run;
    else if (/^(pack|recirc|of|eq|vent)/.test(id)) { top = on ? 'AUTO' : ''; low = !on; }
    else if (/^(eec|tail|wings|hdgRef)/.test(id)) { top = on ? '' : 'NORM'; low = on; }
    else if (/^arm/.test(id)) { top = on ? 'ARMED' : ''; low = testT > Date.now(); }
    else if (id === 'rat') { top = on && run ? 'PRESS' : ''; low = on; }
    else if (/^noz/.test(id)) low = on && !jettisoning();
    else low = on;
    return [top, low];
  }
  const spreadOf = c => (c.x2.length > 3 ? 68 : 50);
  function paint() {
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, W, H);
    const ink = `rgba(236,232,206,${0.55 + 0.45 * +st.brt / 100})`;
    frames.forEach(([x, y, w, h, title]) => { text(title, x + w / 2, y + 13, 12, ink); const m = title.length * 3.4 + 8; if (m < w / 2 - 20) { line(x + 18, y + 9, x + w / 2 - m, y + 9, ink); line(x + w / 2 + m, y + 9, x + w - 18, y + 9, ink); } });
    Object.values(C).forEach(c => {
      const { x, y, id, type } = c;
      if (type === 'k' || (type === 'g' && !Array.isArray(c.x2))) {
        text(c.label, x, y - 30, 12, ink);
        g.strokeStyle = ink; g.lineWidth = 1.5; g.strokeRect(x - 26, y - 26, 52, 52);
        if (/^noz/.test(id)) { g.setLineDash([6, 6]); g.strokeStyle = '#e0352b'; g.lineWidth = 5; g.strokeRect(x - 29, y - 29, 58, 58); g.setLineDash([]); }
        if (live()) { const [top, low] = lamps(c); if (top) text(top, x, y - 3, 12, '#f2f8ff'); if (low && c.x2) text(c.x2, x, y + 13, 11, '#ffae1a'); if (!c.x2 && isLit(id)) { g.fillStyle = '#f2f8ff'; g.fillRect(x - 11, y + 8, 22, 3); } }
      } else if (type === 'p') text(c.label, x, y - 23, 11, ink);
      else if (type === 't') { text(c.label, x, y - 45, 11, ink); text(c.x2[0], x, y - 32, 10, ink); text(c.x2[c.x2.length - 1], x, y + 46, 10, ink); }
      else {
        const sp = spreadOf(c);
        text(c.label, x, y - 52, 12, ink);
        c.x2.forEach((s, i) => { const a = (i / (c.x2.length - 1) * 2 - 1) * sp * Math.PI / 180, sn = Math.sin(a), cs = -Math.cos(a); line(x + sn * 29, y + cs * 29, x + sn * 35, y + cs * 35, ink); text(s, x + sn * 45, y + cs * 40 + 4, 10, st[id] === s ? '#fff' : ink); });
      }
    });
    const iy = C.irsL.y - 64; line(30, iy, 232, iy, ink);
    if (live() && !ac() && (st.irsL === 'ON' || st.irsR === 'ON')) text('ON BAT', 150, C.irsL.y + 3, 10, '#ffae1a');
    SCREENS.forEach(([x, y, w, h, val, col, cap]) => { text(cap, x, y - h / 2 - 4, 9, ink); seg(val(), x, y, w - 4, h - 4, col()); });
  }

  /* ---------------- 3D meshes (panel units, z = height above the panel) ---------------- */
  const ov = document.createElement('canvas');
  ov.style.cssText = 'position:fixed;pointer-events:none;z-index:999970;display:none';
  document.body.appendChild(ov);
  const gl = ov.getContext('webgl2', { premultipliedAlpha: false, antialias: true });
  if (!gl) { toast('OVHD NEEDS WEBGL2'); return; }
  const shader = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(h)); return h; };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, `attribute vec3 p,n,c; attribute float t; uniform mat4 V,M; varying vec3 N,col; varying vec2 uv; varying float tx;
    void main(){ vec4 q=M*vec4(p,1.); gl_Position=V*q; uv=q.xy/vec2(1000.,${H}.); N=mat3(M)*n; col=c; tx=t; }`));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, `precision mediump float; varying vec3 N,col; varying vec2 uv; varying float tx; uniform sampler2D s; uniform vec3 base; uniform float amb,alpha;
    void main(){ float l=max(dot(normalize(N),normalize(vec3(-.35,-.6,.72))),0.);
      vec3 o = col.r<0. ? base*(-col.r)*(.8+.28*l) : col*(.45+.75*l)*amb;
      if(tx>1.5) o=col; else if(tx>.5){ vec4 d=texture2D(s,uv); o=mix(o,d.rgb,d.a); }
      gl_FragColor=vec4(o,alpha); }`));
  gl.linkProgram(prog); gl.useProgram(prog);
  const loc = n => gl.getUniformLocation(prog, n), U = { V: loc('V'), M: loc('M'), base: loc('base'), amb: loc('amb'), alpha: loc('alpha') };
  const AT = ['p', 'n', 'c', 't'].map(n => gl.getAttribLocation(prog, n));
  const tex = gl.createTexture();

  const circle = (r, n = 20, cx = 0, cy = 0) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos(i / n * 6.2832), cy + r * Math.sin(i / n * 6.2832)]);
  const rect = (w, h, cx = 0, cy = 0) => [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
  function prism(m, pts, z0, z1, col, scale = 1, textured = 0, glow = 0) {
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const top = pts.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
    const v = (p, z, n, t) => m.push(p[0], p[1], z, ...n, ...col, glow || t);
    pts.forEach((a, i) => {
      const j = (i + 1) % pts.length, b = pts[j], nx = b[1] - a[1], ny = a[0] - b[0], L = Math.hypot(nx, ny) || 1, n = [nx / L, ny / L, 0.25];
      v(a, z0, n, 0); v(b, z0, n, 0); v(top[j], z1, n, 0); v(a, z0, n, 0); v(top[j], z1, n, 0); v(top[i], z1, n, 0);
      v([cx, cy], z1, [0, 0, 1], textured); v(top[i], z1, [0, 0, 1], textured); v(top[j], z1, [0, 0, 1], textured);
    });
    return m;
  }
  function mesh(data) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return { b, n: data.length / 10 }; }
  const PANEL = [-1, 0, 0], grey = [0.66, 0.67, 0.62], dark = [0.06, 0.06, 0.07], metal = [0.6, 0.62, 0.65], white = [0.95, 0.95, 0.9];

  // selector knob: teardrop body, pointer stripe on the nose, raised ribbed grip with a set-screw hole
  const drop = [[-5, -27], [0, -29], [5, -27], [13, -15], ...circle(18, 24).filter(p => p[1] > -9), [-18, -6], [-13, -15]];
  const knobD = [];
  prism(knobD, drop, 5, 13, grey, 0.98); prism(knobD, drop, 13, 20, grey, 0.86);
  prism(knobD, rect(13, 34, 0, 5), 20, 29, grey, 0.78);
  [2, 7, 12, 17].forEach(y => prism(knobD, rect(12, 2, 0, y), 29, 30.5, white));
  prism(knobD, rect(6, 19, 0, -15), 20, 20.6, dark); prism(knobD, rect(2.4, 19, 0, -15), 20.6, 21.2, white);
  prism(knobD, circle(3.2, 12, 0, -3), 29, 29.8, dark);
  const leverD = prism(prism(prism([], circle(5, 10), 0, 24, metal), circle(8, 12), 22, 29, metal, 1.05), circle(8.4, 12), 29, 33, white, 0.45);
  const landD = prism(prism([], circle(5, 10), 0, 24, metal), rect(46, 9), 22, 27, grey);
  [-16, 0, 16].forEach(x => { prism(landD, circle(8, 12, x, 0), 24, 30, [0.9, 0.86, 0.55], 1, 0, 2); prism(landD, circle(8, 12, x, 0), 30, 34, [0.98, 0.95, 0.7], 0.4, 0, 2); });
  const capD = prism([], rect(42, 42), 0, 11, dark, 0.95, 1);
  const btnD = prism(prism([], circle(11, 16), 0, 9, dark), circle(9, 16), 9, 11, [0.14, 0.14, 0.15], 0.5);
  // flip cover, hinge on the local x axis: side walls, back lip and a clear lid
  const lidD = prism([], rect(50, 52, 0, 26), 15, 18, [0.75, 0.82, 0.88]);
  const rimD = []; [[-25, 26, 3, 52], [25, 26, 3, 52], [0, 52, 53, 3]].forEach(([x, y, w, h]) => prism(rimD, rect(w, h, x, y), 3, 18, [0.55, 0.57, 0.6]));
  prism(rimD, rect(54, 6), 0, 19, metal);

  const base3 = [-1, 0, 0], st3 = [];
  prism(st3, rect(1012, H + 12, 500, H / 2), -14, 0, base3, 1, 1);
  const screw = (x, y) => { prism(st3, circle(6, 10, x, y), 2, 5, metal, 0.8); prism(st3, rect(8, 1.6, x, y), 5, 5.4, dark); };
  frames.forEach(([x, y, w, h]) => { prism(st3, rect(w, h, x + w / 2, y + h / 2), 0, 2, [-1.12, 0, 0], 0.99, 1); [[9, 9], [w - 9, 9], [9, h - 9], [w - 9, h - 9]].forEach(([a, b]) => screw(x + a, y + b)); });
  Object.values(C).forEach(c => {
    if (c.type === 'k' || (c.type === 'g' && !Array.isArray(c.x2))) [[0, -24, 50, 4], [0, 24, 50, 4], [-24, 0, 4, 44], [24, 0, 4, 44]].forEach(([x, y, w, h]) => prism(st3, rect(w, h, c.x + x, c.y + y), 2, 8, [-1.6, 0, 0]));
    else if (c.type === 's' || Array.isArray(c.x2) && c.type === 'g') prism(st3, circle(24, 24, c.x, c.y), 2, 7, dark, 0.94);
    else if (c.type === 't') prism(st3, circle(14, 6, c.x, c.y), 2, 9, metal);
    else prism(st3, circle(16, 18, c.x, c.y), 2, 6, metal, 0.85);
  });
  SCREENS.forEach(([x, y, w, h]) => { prism(st3, rect(w + 6, h + 6, x, y), 0, 5, dark, 0.95); prism(st3, rect(w - 4, h - 4, x, y), 5, 6, dark, 1, 1); });
  const hy = C.disch.y - 60; prism(st3, rect(34, 100, 545, hy), 2, 8, dark); prism(st3, rect(24, 70, 545, hy + 20), 8, 40, [0.1, 0.11, 0.12], 0.85);   // APU bottle handle
  const M = { st: mesh(st3), knob: mesh(knobD), lever: mesh(leverD), land: mesh(landD), cap: mesh(capD), btn: mesh(btnD), lid: mesh(lidD), rim: mesh(rimD) };

  const model = (x, y, z, rz = 0, rx = 0) => { const a = Math.cos(rz), b = Math.sin(rz), c = Math.cos(rx), d = Math.sin(rx); return new Float32Array([a, b, 0, 0, -b * c, a * c, d, 0, b * d, -a * d, c, 0, x, y, z, 1]); };
  function drawMesh(m, mat, alpha = 1) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
    [[3, 0], [3, 12], [3, 24], [1, 36]].forEach(([s, o], i) => { gl.enableVertexAttribArray(AT[i]); gl.vertexAttribPointer(AT[i], s, gl.FLOAT, false, 40, o); });
    gl.uniformMatrix4fv(U.M, false, mat); gl.uniform1f(U.alpha, alpha); gl.drawArrays(gl.TRIANGLES, 0, m.n);
  }
  const isCovered = c => c.type === 'g';

  /* ---------------- cockpit lock ---------------- */
  const scene = () => geofs.api.viewer.scene;
  const partMM = name => { const m = name === 'root' ? inst().object3d.model : ((inst().parts || {})[name] || {})['3dmodel']; return m && ((m._model && m._model.modelMatrix) || m.modelMatrix); };
  function cockpitRef() {       // a cockpit interior part: the exterior (root) matrix goes stale in cockpit view
    const parts = inst().parts || {}, names = Object.keys(parts).filter(n => n.indexOf('g787') !== 0);
    const pfd = names.find(n => parts[n].renderer && /pfd|primary/i.test(n + ' ' + parts[n].renderer.name));
    return [pfd && parts[pfd].parent, pfd, names.find(n => /cockpit|interior|overhead|ovhd/i.test(n)), 'root'].find(n => n && partMM(n)) || 'root';
  }
  const rectPx = () => scene().canvas.getBoundingClientRect();
  function lock() {
    try {
      const sc = scene(), V = Cesium.Cartesian3, ref = cockpitRef(), off = rectPx(), inv = Cesium.Matrix4.inverse(partMM(ref), new Cesium.Matrix4());
      const local = w => { const l = Cesium.Matrix4.multiplyByPoint(inv, w, new V()); return [l.x, l.y, l.z]; };
      const sub = (a, b) => a.map((v, i) => v - b[i]), O = local(sc.camera.positionWC), depth = [];
      const d = cur.map(p => {
        const q = new Cesium.Cartesian2(p[0] * innerWidth - off.left, p[1] * innerHeight - off.top), r = sc.camera.getPickRay(q);
        try { const w = sc.pickPosition(q), dist = w && V.distance(w, sc.camera.positionWC); if (dist < 4) depth.push(dist); } catch (e) {}
        return sub(local(V.add(r.origin, r.direction, new V())), O);
      });
      // the panel is a parallelogram: t0*d0 - t1*d1 + t2*d2 - t3*d3 = 0, with t0 = 1 (Cramer)
      const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
      const m = [d[1].map(v => -v), d[2], d[3].map(v => -v)], rhs = d[0].map(v => -v), D = det(...m);
      const t = [1, ...[0, 1, 2].map(i => det(...m.map((col, j) => (i === j ? rhs : col))) / D)];
      if (!t.every(v => v > 0)) return null;
      depth.sort((a, b) => a - b);
      const k = (depth.length ? depth[depth.length >> 1] : 0.8) * 4 / t.reduce((a, b) => a + b);
      const P = d.map((v, i) => v.map((x, j) => O[j] + x * t[i] * k));
      const X = sub(P[1], P[0]).map((v, i) => (v + P[2][i] - P[3][i]) / 2), Y = sub(P[3], P[0]).map((v, i) => (v + P[2][i] - P[1][i]) / 2);
      let N = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
      const len = Math.hypot(...X) / 1000 / Math.hypot(...N) * (sub(O, P[0]).reduce((a, v, i) => a + v * N[i], 0) < 0 ? -1 : 1);
      N = N.map(v => v * len);
      return { ref, A: [...X.map(v => v / 1000), 0, ...Y.map(v => v / H), 0, ...N, 0, ...P[0], 1] };
    } catch (e) { console.error('[787 OVHD]', e); return null; }
  }

  let painted = '', cur, aligning = false, drag = -1, viewM = null, base = [0.06, 0.1, 0.11];
  const defaults = () => { const h = innerHeight * 0.92, w = h * W / H, x = (innerWidth - w) / 2; return [[x, 20], [x + w, 20], [x + w, 20 + h], [x, 20 + h]].map(p => [p[0] / innerWidth, p[1] / innerHeight]); };
  cur = cfg.corners || defaults();
  function homography(s, d) {
    const A = [];
    s.forEach(([x, y], i) => { const [u, v] = d[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]); });
    for (let i = 0; i < 8; i++) {
      let p = i;
      for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-9) return null;
      [A[i], A[p]] = [A[p], A[i]];
      for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let k = i; k < 9; k++) A[r][k] -= f * A[i][k]; }
    }
    return A.map((r, i) => r[8] / r[i]);
  }
  function viewMatrix(off) {
    if (cfg.anchor && !aligning) {
      const cam = scene().camera, mm = partMM(cfg.anchor.ref), M4 = Cesium.Matrix4;
      if (!mm) return null;
      const proj = M4.computePerspectiveFieldOfView(cam.frustum.fovy, off.width / off.height, 0.01, 100, new M4());
      const mv = M4.multiply(cam.viewMatrix, mm, new M4());          // doubles, so no jitter at world scale
      return new Float32Array(M4.toArray(M4.multiply(proj, M4.multiply(mv, M4.fromArray(cfg.anchor.A), new M4()), new M4())));
    }
    const h = homography([[0, 0], [1000, 0], [1000, H], [0, H]], cur.map(p => [p[0] * innerWidth - off.left, p[1] * innerHeight - off.top]));
    if (!h) return null;
    const a = 2 / off.width, b = 2 / off.height;
    return new Float32Array([h[0] * a - h[6], h[6] - h[3] * b, 0, h[6], h[1] * a - h[7], h[7] - h[4] * b, 0, h[7], 0, -0.0004, -0.001, 0, h[2] * a - 1, 1 - h[5] * b, 0, 1]);
  }

  let sunAt = 0, day = 1;
  function sunlight() {        // 0 = night, 1 = full day, from the sun's elevation
    if (Date.now() - sunAt < 1000) return day;
    sunAt = Date.now();
    try {
      const v = geofs.api.viewer, jd = v.clock.currentTime, T = Cesium.Transforms, V = Cesium.Cartesian3;
      const m = T.computeIcrfToFixedMatrix(jd) || T.computeTemeToPseudoFixedMatrix(jd);
      const sun = Cesium.Matrix3.multiplyByVector(m, Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd), new V());
      const el = V.dot(V.normalize(sun, sun), V.normalize(v.camera.positionWC, new V()));
      const t = Math.max(0, Math.min(1, (el + 0.1) / 0.35));
      day = t * t * (3 - 2 * t);
    } catch (e) {}
    return day;
  }

  function render() {
    const vis = cfg.shown && is787() && (aligning || cockpit());
    ov.style.display = vis ? 'block' : 'none';
    dots.forEach((d, i) => { d.style.display = vis && aligning ? 'block' : 'none'; d.style.left = cur[i][0] * innerWidth + 'px'; d.style.top = cur[i][1] * innerHeight + 'px'; });
    if (!vis) return;
    const off = rectPx(), dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(off.width * dpr), h = Math.round(off.height * dpr);
    if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
    Object.assign(ov.style, { left: off.left + 'px', top: off.top + 'px', width: off.width + 'px', height: off.height + 'px' });
    viewM = viewMatrix(off);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!viewM) return;
    const sun = sunlight();
    base = [6, 11, 13].map((v, i) => (v + ([68, 78, 82][i] - v) * sun) / 255);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const sig = dirty && JSON.stringify([st, live(), Object.values(C).map(c => (c.type === 'k' || c.type === 'g' ? lamps(c) : 0)), SCREENS.map(a => [a[4](), a[5]()])]);
    dirty = false;
    if (sig && sig !== painted) {
      painted = sig; paint();
      const af = gl.getExtension('EXT_texture_filter_anisotropic');
      if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const dome = live() ? (st.storm ? 1 : +st.dome / 100) : 0;
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
    gl.uniformMatrix4fv(U.V, false, viewM); gl.uniform3fv(U.base, base);
    gl.uniform1f(U.amb, Math.min(1, 0.14 + 0.86 * sun + dome * 0.45));
    drawMesh(M.st, model(0, 0, 0));
    const covers = [];
    Object.values(C).forEach(c => {
      const { x, y, id } = c, v = anim[id] || 0;
      if (c.type === 'k' || (c.type === 'g' && !Array.isArray(c.x2))) drawMesh(M.cap, model(x, y, pushT[id] > Date.now() ? -3 : 1));
      else if (c.type === 'p') drawMesh(M.btn, model(x, y, pushT[id] > Date.now() ? 2 : 6));
      else if (c.type === 't') drawMesh(id.startsWith('ldg') ? M.land : M.lever, model(x, y, 8, 0, -v * 0.72));   // ON = down
      else drawMesh(M.knob, model(x, y, 5, v * spreadOf(c) * Math.PI / 180));
      if (isCovered(c)) covers.push(c);
    });
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    covers.forEach(c => {
      const m = model(c.x, c.y - 27, c.id === 'emer' ? 22 : 8, 0, (cov[c.id] || 0) * 1.95);
      drawMesh(M.rim, m); gl.depthMask(false); drawMesh(M.lid, m, 0.28); gl.depthMask(true);
    });
  }
  function animate() {
    Object.values(C).forEach(c => {
      if (isCovered(c)) { const t = guard[c.id] > Date.now() ? 1 : 0, a = cov[c.id] || 0; cov[c.id] = Math.abs(t - a) < 0.01 ? t : a + (t - a) * 0.16; }
      if (!Array.isArray(c.x2)) return;
      const t = c.x2.indexOf(st[c.id]) / (c.x2.length - 1) * 2 - 1, a = anim[c.id] === undefined ? t : anim[c.id];
      anim[c.id] = a + (t - a) * 0.28;
    });
  }

  /* ---------------- input: only clicks on a control are taken, the camera still drags elsewhere ---------------- */
  let leftSide = false;
  function hit(e) {
    if (ov.style.display === 'none' || !viewM || aligning) return null;
    const t = e.target;
    if (t && t.closest && t.closest('button,input,select,textarea,a,label,[role=button],[style*="999"],#g787panel,#geofs-mcp-container,#lls-panel,.geofs-list,.geofs-ui-bottom')) return null;
    const off = rectPx(), m = viewM;
    const pr = (x, y, z) => { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return w > 0 ? [off.left + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2 * off.width, off.top + (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2 * off.height] : null; };
    let best = null, bd = 1.1;
    Object.values(C).forEach(c => {
      const a = pr(c.x, c.y, 14), b = pr(c.x + 31, c.y, 14), d = pr(c.x, c.y + 31, 14);
      if (!a || !b || !d) return;
      const r = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1]));
      const q = Math.hypot(e.clientX - a[0], e.clientY - a[1]) / r;
      if (q < bd) { bd = q; best = c; leftSide = e.clientX < a[0]; }
    });
    return best;
  }
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  addEventListener('pointerdown', e => {
    const c = hit(e);
    if (!c) return;
    swallow(e); pushT[c.id] = Date.now() + 160; press(c, e.button === 2 || e.shiftKey || (Array.isArray(c.x2) && c.x2.length > 2 && leftSide)); dirty = true;
  }, true);
  ['mousedown', 'click', 'dblclick', 'contextmenu'].forEach(n => addEventListener(n, e => { if (hit(e)) swallow(e); }, true));
  addEventListener('wheel', e => { const c = hit(e); if (c && c.type === 's') { swallow(e); press(c, e.deltaY < 0); dirty = true; } }, { capture: true, passive: false });
  addEventListener('pointermove', e => { if (drag >= 0) cur[drag] = [e.clientX / innerWidth, e.clientY / innerHeight]; });
  addEventListener('pointerup', () => { drag = -1; });

  const dots = [0, 1, 2, 3].map(i => {
    const d = document.createElement('div');
    d.textContent = i + 1;
    d.style.cssText = 'position:fixed;width:22px;height:22px;margin:-11px;border-radius:50%;background:#4dff6a;color:#000;font:bold 12px/22px Arial;text-align:center;z-index:999996;display:none;cursor:move;touch-action:none';
    d.onpointerdown = e => { e.preventDefault(); e.stopPropagation(); drag = i; };
    document.body.appendChild(d); return d;
  });
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:8px;bottom:78px;z-index:999995;display:flex;gap:4px';
  document.body.appendChild(bar);
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label; b.style.cssText = 'background:#1b252d;color:#fff;border:1px solid #77808c;border-radius:4px;padding:4px 9px;font:12px Arial;cursor:pointer';
    b.onclick = () => { b.blur(); fn(b); }; bar.appendChild(b); return b;
  };
  const toggle = () => { cfg.shown = !cfg.shown; save(); dirty = true; };
  button('787 OVHD', toggle);
  button('Align', b => {
    if (aligning) { cfg.anchor = lock(); cfg.corners = cur; aligning = false; toast(cfg.anchor ? (cfg.anchor.ref === 'root' ? 'NO COCKPIT PART, LOCK MAY DRIFT' : 'OVHD LOCKED') : 'LOCK FAILED, CHECK CORNER ORDER'); }
    else { aligning = true; cfg.shown = true; }
    b.textContent = aligning ? 'Lock' : 'Align'; save(); dirty = true;
  });
  button('Reset', () => { cfg.anchor = cfg.corners = null; cur = defaults(); save(); });
  addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyO') toggle(); });

  /* ---------------- loops ---------------- */
  let lastAc = null, last = Date.now(), n = 0, hooked = false;
  preset(true); readFuel();
  setInterval(() => {
    const now = Date.now(), dt = Math.min(1, (now - last) / 1000); last = now;
    const a = inst(), ok = !!a && is787();
    bar.style.display = ok ? 'flex' : 'none';
    if (!ok) { ov.style.display = 'none'; lastAc = null; return; }
    if (a !== lastAc) { lastAc = a; was = !!vals().enginesOn; preset(was); readFuel(); base787 = null; Object.keys(sent).forEach(k => delete sent[k]); }
    if (!hooked) { try { scene().postRender.addEventListener(() => { try { animate(); render(); } catch (e) { console.error('[787 OVHD]', e); } }); hooked = true; } catch (e) {} }
    step(dt); lights(); checklists();
    if (++n % 4 === 0) writeFuel();
    if (n % 16 === 0) {
      const bus = (window.GFSBus = window.GFSBus || {}), m = (bus.msgs = bus.msgs || []);
      cautions().slice(0, 7).forEach(t => m.push({ t: now, text: t }));
      while (m.length > 20) m.shift();
    }
    dirty = true;
  }, 250);
  window.g787ovhd = { state: () => st, open: toggle };
})();
