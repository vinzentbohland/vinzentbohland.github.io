// Controller page: how ROSCO runs the IEA 15 MW turbine. All curves are OpenFAST 4.2.1 + ROSCO 2.10
// runs precomputed in controller/tools (run_ctrl_cases.sh, ctrl_extract.py) and drawn here with plain
// canvas code. No libraries, no third-party requests.

const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const $ = s => document.querySelector(s);
const fmt = (v, d = 1) => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d = 1) => (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v), d);
let C = null;
const RATED_RPM = 7.56, RATED_WIND = 10.59;

// ------------------------------------------------------------------ chart helpers
function setup(cv) {
  const dpr = Math.min(devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.font = '11px Inter, system-ui, sans-serif'; return { g, W, H };
}
function niceTicks(lo, hi, n = 4) {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= step0);
  const t = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) t.push(+v.toFixed(6));
  t.step = step; return t;
}
function range(arrs, pad = 0.08, zero = false) {
  let lo = Infinity, hi = -Infinity;
  for (const a of arrs) for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (zero) lo = Math.min(lo, 0);
  const d = (hi - lo) || Math.abs(hi) * 0.1 || 1; return [lo - (zero && lo === 0 ? 0 : d * pad), hi + d * pad];
}
// box: {x, y, w, h} in px; returns mapping functions
function frame(g, box, xr, yr, o = {}) {
  const X = x => box.x + (x - xr[0]) / (xr[1] - xr[0]) * box.w, Y = y => box.y + box.h - (y - yr[0]) / (yr[1] - yr[0]) * box.h;
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1; g.textAlign = 'right'; g.textBaseline = 'middle';
  const yt = o.yticks || niceTicks(yr[0], yr[1], o.ny || 3);
  const st = yt.step || (yt.length > 1 ? yt[1] - yt[0] : 1), dec = Math.max(0, -Math.floor(Math.log10(st) + 1e-9));
  for (const v of yt) {
    if (v < yr[0] - 1e-9 || v > yr[1] + 1e-9) continue;
    g.beginPath(); g.moveTo(box.x, Math.round(Y(v)) + .5); g.lineTo(box.x + box.w, Math.round(Y(v)) + .5); g.stroke();
    g.fillText(o.yfmt ? o.yfmt(v) : fmt(v, dec), box.x - 6, Y(v));
  }
  if (o.xticks !== false) {
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const v of (o.xticks || niceTicks(xr[0], xr[1], 6))) g.fillText((o.xfmt || (a => a))(v), X(v), box.y + box.h + 5);
  }
  return { X, Y, box, xr, yr };
}
function ylabel(g, text, x, yc) { g.save(); g.fillStyle = css('--muted'); g.translate(x, yc); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 0, 0); g.restore(); }
function line(g, F, xs, ys, color, w = 1.6, dash = []) {
  g.strokeStyle = color; g.lineWidth = w; g.setLineDash(dash); g.lineJoin = 'round'; g.beginPath();
  let on = false;
  for (let i = 0; i < ys.length; i++) {
    const x = xs(i); if (x < F.xr[0] - 1e-6 || x > F.xr[1] + 1e-6) { on = false; continue; }
    on ? g.lineTo(F.X(x), F.Y(ys[i])) : g.moveTo(F.X(x), F.Y(ys[i])); on = true;
  }
  g.stroke(); g.setLineDash([]);
}
const tsx = s => i => s.t0 + i / s.hz;                 // time of sample i
const at = (s, key, t) => s[key][Math.max(0, Math.min(s[key].length - 1, Math.round((t - s.t0) * s.hz)))];
function slice(s, key, t0, t1) {                        // samples within [t0, t1]
  const i0 = Math.max(0, Math.floor((t0 - s.t0) * s.hz)), i1 = Math.min(s[key].length - 1, Math.ceil((t1 - s.t0) * s.hz));
  return s[key].slice(i0, i1 + 1);
}

const tip = Object.assign(document.createElement('div'), { className: 'farm-tip', hidden: true });
function showTip(ev, html) {
  tip.innerHTML = html; tip.hidden = false;
  const r = tip.getBoundingClientRect(), x = ev.clientX + 14, y = ev.clientY + 14;
  tip.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; tip.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
const hideTip = () => { tip.hidden = true; };

// Stacked time-series panels sharing one time axis.
// panels: [{label, unit, dec, series: [{s, key, color, w, dash, name}], yr?, zero?}]
function drawStack(cv, panels, xr, o = {}) {
  const { g, W, H } = setup(cv), L = 58, R = 12, T = 8, B = 34, gap = 14;
  const ph = (H - T - B - gap * (panels.length - 1)) / panels.length, F = [];
  panels.forEach((p, k) => {
    const box = { x: L, y: T + k * (ph + gap), w: W - L - R, h: ph };
    const yr = p.yr || range(p.series.map(q => slice(q.s, q.key, xr[0], xr[1])), 0.12, p.zero);
    const f = frame(g, box, xr, yr, { ny: 2, xticks: k === panels.length - 1 ? undefined : false, xfmt: o.xfmt });
    if (o.marks) for (const m of o.marks) { g.strokeStyle = css('--line'); g.setLineDash([3, 3]); g.beginPath(); g.moveTo(f.X(m), box.y); g.lineTo(f.X(m), box.y + box.h); g.stroke(); g.setLineDash([]); }
    g.save(); g.beginPath(); g.rect(box.x, box.y - 2, box.w, box.h + 4); g.clip();
    for (const q of p.series) line(g, f, tsx(q.s), q.s[q.key], q.color, q.w ?? 1.6, q.dash || []);
    g.restore();
    g.textAlign = 'left'; g.textBaseline = 'top'; g.font = '600 11px Inter, system-ui, sans-serif';
    const lab = p.label + (p.unit ? ` [${p.unit}]` : ''), lw = g.measureText(lab).width;
    g.fillStyle = css('--bg'); g.globalAlpha = 0.85; g.fillRect(box.x + 2, box.y, lw + 8, 15); g.globalAlpha = 1;
    g.fillStyle = css('--ink'); g.fillText(lab, box.x + 6, box.y + 2); g.font = '11px Inter, system-ui, sans-serif';
    F.push(f);
  });
  g.fillStyle = css('--muted'); g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(o.xlab || 'Time [s]', L + (W - L - R) / 2, H - 14);
  if (o.cursor != null && o.cursor >= xr[0] && o.cursor <= xr[1]) {
    g.strokeStyle = css('--ink'); g.lineWidth = 1; const x = Math.round(F[0].X(o.cursor)) + .5;
    g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke();
  }
  cv._stack = { F, panels, xr, o };
}
function stackHover(cv, ev, redraw, fmtT) {
  const st = cv._stack; if (!st) return;
  const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, f = st.F[0];
  const t = st.xr[0] + (x - f.box.x) / f.box.w * (st.xr[1] - st.xr[0]);
  if (t < st.xr[0] || t > st.xr[1]) { hideTip(); return; }
  redraw(t);
  const rows = st.panels.map(p => `<b>${p.label}</b> ` + p.series.map(q => (q.name ? `<span style="color:${q.color}">${q.name}</span> ` : '') + fmt(at(q.s, q.key, t), p.dec ?? 1)).join(' · ') + (p.unit ? ' ' + p.unit : ''));
  showTip(ev, `<b>${fmtT ? fmtT(t) : 't = ' + fmt(t, 1) + ' s'}</b><br>` + rows.join('<br>'));
}

// ------------------------------------------------------------------ 1. operating regions
function regions() {
  // Region 1.5 ends where tracking the best tip-speed ratio (9) would need more than the 5 rpm minimum; with this
  // tuning the rated rotor speed is reached at rated wind speed, so there is no separate region 2.5.
  const lo = 5 * Math.PI / 30 * 120.97 / 9;
  return [{ id: '1.5', name: 'Region 1.5', from: 3, to: lo, txt: 'minimum rotor speed' }, { id: '2', name: 'Region 2', from: lo, to: RATED_WIND, txt: 'best tip-speed ratio' },
          { id: '3', name: 'Region 3', from: RATED_WIND, to: 25, txt: 'rated power, pitching' }];
}
const REG_COL = ['--series-3', '--series-1', '--accent'];
let regHover = -1;
const REG_CHARTS = [
  { id: 'reg-rpm', key: 'rpm', label: 'Rotor speed', unit: 'rpm', dec: 2, tune: 'omega_op' },
  { id: 'reg-torque', key: 'torque', label: 'Generator torque', unit: 'MN m', dec: 1 },
  { id: 'reg-pitch', key: 'pitch', label: 'Blade pitch', unit: '°', dec: 1, tune: 'pitch_op', tuneMin: 'ps_min_bld_pitch' },
  { id: 'reg-power', key: 'power', label: 'Power', unit: 'MW', dec: 1 }];
function drawRegion(c) {
  const cv = document.getElementById(c.id), { g, W, H } = setup(cv), st = C.stair_base.steady, R = regions();
  const xr = [3, 25], yv = st.map(s => s[c.key]), yr = range([yv], 0.1, true);
  const box = { x: 48, y: 10, w: W - 60, h: H - 46 };
  const F = frame(g, box, xr, yr, { ny: 3 });
  R.forEach((r, k) => {
    g.fillStyle = css(REG_COL[k]); g.globalAlpha = [0.1, 0, 0.06][k];
    g.fillRect(F.X(r.from), box.y, F.X(r.to) - F.X(r.from), box.h); g.globalAlpha = 1;
  });
  g.fillStyle = css('--muted'); g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('Wind speed [m/s]', box.x + box.w / 2, H - 14);
  ylabel(g, `${c.label} [${c.unit}]`, 10, box.y + box.h / 2);
  if (c.tune) {
    const T = C.tuning.base; line(g, F, i => T.v[i], T[c.tune], css('--muted'), 1.2, [4, 3]);
  }
  if (c.tuneMin) { const T = C.tuning.base; line(g, F, i => T.v[i], T[c.tuneMin], css('--series-2'), 1.2, [1, 3]); }
  line(g, F, i => st[i].wind, yv, css('--series-1'), 1.8);
  st.forEach((s, i) => {
    g.fillStyle = i === regHover ? css('--ink') : css('--series-1'); g.beginPath(); g.arc(F.X(s.wind), F.Y(s[c.key]), i === regHover ? 4.5 : 2.8, 0, 7); g.fill();
  });
  cv._F = F;
}
function regionMove(ev, cv) {
  const F = cv._F; if (!F) return; const r = cv.getBoundingClientRect(), x = ev.clientX - r.left;
  const st = C.stair_base.steady; let best = -1, bd = 1e9;
  st.forEach((s, i) => { const d = Math.abs(F.X(s.wind) - x); if (d < bd) { bd = d; best = i; } });
  if (bd > 30) { hideTip(); if (regHover !== -1) { regHover = -1; REG_CHARTS.forEach(drawRegion); } return; }
  regHover = best; REG_CHARTS.forEach(drawRegion);
  const s = st[best], R = regions(), reg = R.find(q => s.wind >= q.from - 1e-6 && s.wind < q.to - 1e-6) || R[2];
  showTip(ev, `<b>${fmt(s.wind, 1)} m/s</b> · ${reg.name} (${reg.txt})<br>Rotor speed ${fmt(s.rpm, 2)} rpm<br>Generator torque ${fmt(s.torque, 1)} MN m<br>Blade pitch ${fmt(s.pitch, 1)}°<br>Power ${fmt(s.power, 2)} MW<br>Thrust ${fmt(s.thrust, 2)} MN<br>Tip-speed ratio ${fmt(s.rpm * Math.PI / 30 * 120.97 / s.wind, 1)}`);
}

// ------------------------------------------------------------------ 2. step responses on the staircase
const S2 = { step: 9 };                                 // index of the level after the step
function stepLabel(i) { const L = C.levels; return `${fmt(L[i - 1], L[i - 1] % 1 ? 1 : 0)} → ${fmt(L[i], L[i] % 1 ? 1 : 0)} m/s`; }
function drawSteps(cursor) {
  const s = C.stair_base.ts, ts = C.dwell * S2.step, xr = [ts - 10, ts + 50];
  const c1 = css('--series-1'), c2 = css('--series-2'), mu = css('--muted');
  drawStack($('#step-chart'), [
    { label: 'Wind', unit: 'm/s', dec: 2, ydec: 1, series: [{ s, key: 'wind', color: mu, w: 1.4, name: 'actual' }, { s, key: 'west', color: c2, name: 'estimated' }] },
    { label: 'Rotor speed', unit: 'rpm', dec: 2, ydec: 1, series: [{ s, key: 'refrpm', color: mu, w: 1.2, dash: [4, 3], name: 'target' }, { s, key: 'rpm', color: c1, name: 'actual' }] },
    { label: 'Generator torque', unit: 'MN m', dec: 2, ydec: 0, series: [{ s, key: 'torque', color: c1 }] },
    { label: 'Blade pitch', unit: '°', dec: 2, ydec: 0, series: [{ s, key: 'minpit', color: c2, w: 1.2, dash: [1, 3], name: 'minimum' }, { s, key: 'pitch', color: c1, name: 'actual' }] },
    { label: 'Power', unit: 'MW', dec: 2, ydec: 0, series: [{ s, key: 'power', color: c1 }] }], xr,
    { cursor, marks: [ts], xfmt: v => (v - ts > 0 ? '+' : '') + Math.round(v - ts), xlab: 'Time after the step [s]' });
  drawOverview();
  $('#step-out').textContent = stepLabel(S2.step);
  const R = regions(), L = C.levels, reg = u => (R.find(q => u >= q.from - 1e-6 && u < q.to - 1e-6) || R[2]).name;
  const a = reg(L[S2.step - 1]), b = reg(L[S2.step]);
  $('#step-region').textContent = a === b ? a : `${a} → ${b}`;
}
function drawOverview() {
  const cv = $('#step-overview'), { g, W, H } = setup(cv), s = C.stair_base.ts, n = s.wind.length;
  const box = { x: 58, y: 6, w: W - 70, h: H - 22 }, xr = [0, (n - 1) / s.hz];
  const F = frame(g, box, xr, [3, 26], { yticks: [5, 15, 25], xticks: false });
  const ts = C.dwell * S2.step;
  g.fillStyle = css('--accent'); g.globalAlpha = 0.15; g.fillRect(F.X(ts - 10), box.y, F.X(ts + 50) - F.X(ts - 10), box.h); g.globalAlpha = 1;
  line(g, F, tsx(s), s.wind, css('--muted'), 1.2);
  line(g, F, tsx(s), s.power.map(p => 3 + p / 15 * 23), css('--series-1'), 1.2);
  g.fillStyle = css('--muted'); g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText('Whole run, 26 minutes', box.x, H - 1);
  cv._F = F;
}
function overviewPick(ev) {
  const cv = $('#step-overview'), F = cv._F; if (!F) return;
  const r = cv.getBoundingClientRect(), t = F.xr[0] + (ev.clientX - r.left - F.box.x) / F.box.w * (F.xr[1] - F.xr[0]);
  const i = Math.max(1, Math.min(C.levels.length - 1, Math.round(t / C.dwell))); S2.step = i; $('#step-range').value = i; drawSteps();
}

// ------------------------------------------------------------------ 3. pitch-loop bandwidth
const BW = ['0.1', '0.2', '0.3'], BW_COL = ['--series-3', '--series-1', '--series-2'];
function drawTuning(cursor) {
  const S = C.steps, ser = key => [2, 0, 1].map(j => ({ s: S[BW[j]], key, color: css(BW_COL[j]), name: `ω ${BW[j]}` }));   // official on top
  drawStack($('#bw-chart'), [
    { label: 'Wind', unit: 'm/s', dec: 1, ydec: 0, series: [{ s: S['0.2'], key: 'wind', color: css('--muted') }] },
    { label: 'Rotor speed', unit: 'rpm', dec: 2, ydec: 1, series: ser('rpm') },
    { label: 'Blade pitch', unit: '°', dec: 1, ydec: 0, series: ser('pitch') },
    { label: 'Tower base bending', unit: 'MN m', dec: 0, ydec: 0, series: ser('twrMy') }], [30, 230], { cursor, marks: [40, 130] });
}
function fillTuning() {
  const tb = $('#bw-table'); if (!tb) return;
  const names = { '0.1': 'Slow, ω = 0.1 rad/s', '0.2': 'Official, ω = 0.2 rad/s', '0.3': 'Fast, ω = 0.3 rad/s' };
  tb.innerHTML = BW.map((k, j) => { const m = C.steps[k].metrics; return `<tr><td><span class="key" style="background:var(${BW_COL[j]})"></span>${names[k]}</td><td>${fmt(m.rpm_peak, 2)} rpm (${sgn(m.over_pct, 1)} %)</td><td>${m.settle_s > 89 ? 'not within 90 s' : fmt(m.settle_s, 0) + ' s'}</td><td>${fmt(m.pitch_rate_max, 2)} °/s</td><td>${fmt(m.power_peak, 1)} MW</td><td>${fmt(m.twr_peak, 0)} MN m</td></tr>`; }).join('');
}

// ------------------------------------------------------------------ 4. peak shaving
function drawShaveSteady() {
  for (const [id, key, label, unit, tk] of [['ps-thrust', 'thrust', 'Rotor thrust', 'MN'], ['ps-pitch', 'pitch', 'Blade pitch', '°', 'ps_min_bld_pitch'], ['ps-power', 'power', 'Power', 'MW']]) {
    const cv = document.getElementById(id); if (!cv) continue;
    const { g, W, H } = setup(cv), A = C.stair_base.steady, B = C.stair_ps80.steady;
    const xr = [5, 18], sel = a => a.filter(s => s.wind >= 5 && s.wind <= 18);
    const yr = range([sel(A).map(s => s[key]), sel(B).map(s => s[key])], 0.1, key !== 'thrust');
    const box = { x: 48, y: 10, w: W - 60, h: H - 46 }, F = frame(g, box, xr, yr, { ny: 3 });
    g.fillStyle = css('--accent'); g.globalAlpha = 0.07; g.fillRect(F.X(RATED_WIND), box.y, box.x + box.w - F.X(RATED_WIND), box.h); g.globalAlpha = 1;
    g.fillStyle = css('--muted'); g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('Wind speed [m/s]', box.x + box.w / 2, H - 14);
    ylabel(g, `${label} [${unit}]`, 10, box.y + box.h / 2);
    for (const [arr, col] of [[A, css('--series-1')], [B, css('--series-2')]]) {
      line(g, F, i => arr[i].wind, arr.map(s => s[key]), col, 1.8);
      arr.forEach(s => { if (s.wind < 5 || s.wind > 18) return; g.fillStyle = col; g.beginPath(); g.arc(F.X(s.wind), F.Y(s[key]), 2.6, 0, 7); g.fill(); });
    }
    cv._F = F;
  }
}
function shaveMove(ev, cv) {
  const F = cv._F; if (!F) return; const r = cv.getBoundingClientRect(), x = ev.clientX - r.left;
  const A = C.stair_base.steady, B = C.stair_ps80.steady; let best = -1, bd = 1e9;
  A.forEach((s, i) => { if (s.wind < 5 || s.wind > 18) return; const d = Math.abs(F.X(s.wind) - x); if (d < bd) { bd = d; best = i; } });
  if (bd > 30) { hideTip(); return; }
  const a = A[best], b = B[best], pc = (p, q) => sgn(100 * (q / p - 1), 1) + ' %';
  showTip(ev, `<b>${fmt(a.wind, 1)} m/s</b><br>Thrust ${fmt(a.thrust, 2)} → ${fmt(b.thrust, 2)} MN (${pc(a.thrust, b.thrust)})<br>Power ${fmt(a.power, 2)} → ${fmt(b.power, 2)} MW (${pc(a.power, b.power)})<br>Pitch ${fmt(a.pitch, 1)}° → ${fmt(b.pitch, 1)}°<br><span class="tip-hint">Without → with peak shaving</span>`);
}
const S4 = { t: 200 };
function drawShaveTurb(cursor) {
  const A = C.turb.base.ts, B = C.turb.ps80.ts, c1 = css('--series-1'), c2 = css('--series-2'), xr = [S4.t, S4.t + 120];
  drawStack($('#ps-turb'), [
    { label: 'Wind at hub', unit: 'm/s', dec: 1, ydec: 0, series: [{ s: A, key: 'wind', color: css('--muted') }] },
    { label: 'Rotor thrust', unit: 'MN', dec: 2, ydec: 1, series: [{ s: A, key: 'thrust', color: c1, name: 'without' }, { s: B, key: 'thrust', color: c2, name: 'with' }] },
    { label: 'Blade pitch', unit: '°', dec: 1, ydec: 0, series: [{ s: A, key: 'pitch', color: c1, name: 'without' }, { s: B, key: 'pitch', color: c2, name: 'with' }] },
    { label: 'Power', unit: 'MW', dec: 1, ydec: 0, series: [{ s: A, key: 'power', color: c1, name: 'without' }, { s: B, key: 'power', color: c2, name: 'with' }] }], xr, { cursor });
  $('#ps-t-out').textContent = `${Math.round(S4.t)}–${Math.round(S4.t + 120)} s`;
}
function fillShave() {
  const a = C.turb.base.stats, b = C.turb.ps80.stats, pc = (p, q) => sgn(100 * (q / p - 1), 1) + ' %';
  const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  set('ps-max-thrust', pc(a.thrust_max, b.thrust_max)); set('ps-twr-del', pc(a.twr_del, b.twr_del));
  set('ps-mean-power', pc(a.power_mean, b.power_mean)); set('ps-flap-del', pc(a.flap_del, b.flap_del));
  set('ps-max-thrust-abs', `${fmt(a.thrust_max, 2)} → ${fmt(b.thrust_max, 2)} MN`);
  set('ps-mean-power-abs', `${fmt(a.power_mean, 2)} → ${fmt(b.power_mean, 2)} MW`);
  const A = C.stair_base.steady, B = C.stair_ps80.steady, iR = C.levels.indexOf(11);
  set('ps-steady-peak', `${fmt(Math.max(...A.map(s => s.thrust)), 2)} MN`); set('ps-steady-peak80', `${fmt(Math.max(...B.map(s => s.thrust)), 2)} MN`);
  set('ps-11-power', pc(A[iR].power, B[iR].power));
  }

// ------------------------------------------------------------------ init
function drawAll() { REG_CHARTS.forEach(drawRegion); drawSteps(); drawTuning(); drawShaveSteady(); drawShaveTurb(); }
async function init() {
  document.body.appendChild(tip);
  C = await fetch('controller/data/ctrl.json?v=1').then(r => r.json());
  document.querySelectorAll('[data-status]').forEach(el => { el.hidden = true; });
  fillTuning(); fillShave();
  for (const c of REG_CHARTS) {
    const cv = document.getElementById(c.id);
    cv.addEventListener('pointermove', ev => regionMove(ev, cv)); cv.addEventListener('pointerleave', () => { hideTip(); regHover = -1; REG_CHARTS.forEach(drawRegion); });
  }
  const sr = $('#step-range'); sr.max = C.levels.length - 1; sr.value = S2.step;
  sr.addEventListener('input', () => { S2.step = +sr.value; drawSteps(); });
  document.querySelectorAll('#step-presets button').forEach(b => b.addEventListener('click', () => { S2.step = C.levels.indexOf(+b.dataset.to); sr.value = S2.step; drawSteps(); }));
  const ov = $('#step-overview'); let drag = false;
  ov.addEventListener('pointerdown', ev => { drag = true; ov.setPointerCapture(ev.pointerId); overviewPick(ev); });
  ov.addEventListener('pointermove', ev => { if (drag) overviewPick(ev); }); ov.addEventListener('pointerup', () => { drag = false; });
  const hov = (cv, redraw, fmtT) => { cv.addEventListener('pointermove', ev => stackHover(cv, ev, redraw, fmtT)); cv.addEventListener('pointerleave', () => { hideTip(); redraw(); }); };
  hov($('#step-chart'), drawSteps, t => `${sgn(t - C.dwell * S2.step, 1)} s after the step`);
  hov($('#bw-chart'), drawTuning);
  hov($('#ps-turb'), drawShaveTurb);
  for (const id of ['ps-thrust', 'ps-pitch', 'ps-power']) { const cv = document.getElementById(id); cv.addEventListener('pointermove', ev => shaveMove(ev, cv)); cv.addEventListener('pointerleave', hideTip); }
  const pt = $('#ps-t'); pt.addEventListener('input', () => { S4.t = +pt.value; drawShaveTurb(); });
  drawAll();
  new ResizeObserver(drawAll).observe(document.querySelector('main'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawAll);
}
init().catch(e => { console.error(e); document.querySelectorAll('[data-status]').forEach(el => { el.textContent = 'Could not load the controller data.'; }); });
