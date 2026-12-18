// Analysis sections of turbine-simulation.html: power/thrust curves and damage-equivalent loads.
// Bundled together with sim-viewer.src.js. State (selected case, replay time, channel values) comes from the viewer.

const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const CASE_U = { U08: 8, U12: 12, U18: 18, U24: 24 };
let S = null;                                  // summary.json
let get = null;                                // () => ({ caseId, t, val, ready })
const plots = [];

function niceTicks(lo, hi, n = 4) {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= step0);
  const ticks = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}
function setup(cv) {
  const dpr = Math.min(devicePixelRatio, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.font = '11px system-ui, sans-serif'; return { g, W, H };
}
function axes(g, W, H, xr, yr, xlab, ylab) {
  const m = { l: 40, r: 10, t: 10, b: 36 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
  const X = x => m.l + (x - xr[0]) / (xr[1] - xr[0]) * pw, Y = y => m.t + ph - (y - yr[0]) / (yr[1] - yr[0]) * ph;
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1;
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const v of niceTicks(yr[0], yr[1])) { g.beginPath(); g.moveTo(m.l, Math.round(Y(v)) + .5); g.lineTo(W - m.r, Math.round(Y(v)) + .5); g.stroke(); g.fillText(v, m.l - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const v of niceTicks(xr[0], xr[1], 6)) g.fillText(v, X(v), H - m.b + 5);
  g.fillText(xlab, m.l + pw / 2, H - 14);
  g.save(); g.translate(10, m.t + ph / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(ylab, 0, 0); g.restore();
  return { X, Y, m, pw, ph };
}

// ---------- operating curve: steady BEM table, 10-min means, live replay point ----------
function drawCurve(p) {
  const { g, W, H } = setup(p.cv), st = get(), key = p.key;
  const ymax = key === 'power' ? 18 : 3.2;
  const A = axes(g, W, H, [0, 26], [0, ymax], 'Wind speed [m/s]', key === 'power' ? 'Power [MW]' : 'Thrust [MN]');
  // rated wind speed and cut-out
  g.setLineDash([3, 3]); g.strokeStyle = css('--muted');
  for (const u of [10.59, 25]) { g.beginPath(); g.moveTo(A.X(u), A.m.t); g.lineTo(A.X(u), A.m.t + A.ph); g.stroke(); }
  g.setLineDash([]); g.fillStyle = css('--muted'); g.textAlign = 'left'; g.textBaseline = 'top';
  g.fillText('rated', A.X(10.59) + 4, A.m.t + 2); g.textAlign = 'right'; g.fillText('cut-out', A.X(25) - 4, A.m.t + 2);
  // replay trail (last 30 s): rotor-averaged wind vs instantaneous value
  if (st.ready) {
    const vk = key === 'power' ? 'power' : 'thrust';
    g.fillStyle = css('--muted'); g.globalAlpha = 0.45;
    for (let tt = Math.max(0, st.t - 30); tt <= st.t; tt += 0.5) { g.beginPath(); g.arc(A.X(st.val('windRot', tt)), A.Y(st.val(vk, tt)), 1.6, 0, 7); g.fill(); }
    g.globalAlpha = 1;
  }
  // steady curve
  g.strokeStyle = css('--accent'); g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
  S.steady.wind.forEach((u, i) => { const x = A.X(u), y = A.Y(S.steady[key][i]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  // 10-min means of the OpenFAST runs, +- 1 std
  for (const [cid, c] of Object.entries(S.cases)) {
    const x = A.X(c.windRot.mean), y = A.Y(c[key].mean), sel = cid === st.caseId;
    g.strokeStyle = css('--ink'); g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, A.Y(c[key].mean - c[key].std)); g.lineTo(x, A.Y(c[key].mean + c[key].std)); g.stroke();
    g.beginPath(); g.moveTo(A.X(c.windRot.mean - c.windRot.std), y); g.lineTo(A.X(c.windRot.mean + c.windRot.std), y); g.stroke();
    g.fillStyle = sel ? css('--ink') : css('--bg'); g.beginPath(); g.arc(x, y, sel ? 5 : 4, 0, 7); g.fill(); g.stroke();
  }
  // live point
  if (st.ready) {
    const vk = key === 'power' ? 'power' : 'thrust', u = st.val('windRot'), v = st.val(vk);
    g.fillStyle = css('--accent'); g.strokeStyle = css('--bg'); g.lineWidth = 2;
    g.beginPath(); g.arc(A.X(u), A.Y(v), 6, 0, 7); g.fill(); g.stroke();
    p.now.textContent = `${u.toFixed(1)} m/s → ${v.toFixed(2)} ${key === 'power' ? 'MW' : 'MN'}`;
  }
}

// ---------- damage-equivalent loads: one small bar chart per load channel ----------
function drawDEL(p) {
  const { g, W, H } = setup(p.cv), st = get(), ids = Object.keys(S.cases);
  const vals = ids.map(id => S.cases[id].del[p.key]), vmax = Math.max(...Object.values(S.cases).flatMap(c => Object.values(c.del))) * 1.12;
  const A = axes(g, W, H, [0, 1], [0, vmax], 'Mean wind speed', 'DEL [MN m]');
  g.clearRect(0, H - A.m.b + 2, W, A.m.b);                       // replace numeric x labels with case labels
  const bw = A.pw / ids.length;
  ids.forEach((id, i) => {
    const x0 = A.m.l + i * bw + bw * 0.2, w = bw * 0.6, y = A.Y(vals[i]), y0 = A.Y(0), sel = id === st.caseId;
    g.fillStyle = sel ? css('--accent') : css('--line');
    const r = Math.min(4, w / 2); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0, y + r); g.quadraticCurveTo(x0, y, x0 + r, y);
    g.lineTo(x0 + w - r, y); g.quadraticCurveTo(x0 + w, y, x0 + w, y + r); g.lineTo(x0 + w, y0); g.fill();
    g.fillStyle = css('--ink'); g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText(vals[i].toFixed(0), x0 + w / 2, y - 3);
    g.fillStyle = sel ? css('--ink') : css('--muted'); g.textBaseline = 'top'; g.fillText(`${CASE_U[id]} m/s`, x0 + w / 2, H - A.m.b + 5);
  });
  g.fillStyle = css('--muted'); g.textAlign = 'center'; g.fillText('Mean wind speed', A.m.l + A.pw / 2, H - 14);
}


// ---------- Campbell diagram: natural frequencies vs wind speed against rotor excitations nP ----------
function drawCampbell(p) {
  const { g, W, H } = setup(p.cv), st = get(), C = S.campbell;
  const A = axes(g, W, H, [3, 25], [0, 1.6], 'Wind speed [m/s]', 'Frequency [Hz]');
  const sw = S.steady.wind, rpm = S.steady.rpm, sel = sw.map((u, i) => i).filter(i => sw[i] >= 3 && sw[i] <= 25);
  // excitations 1P, 3P, 6P, 9P from the steady rotor-speed schedule
  g.setLineDash([4, 3]); g.lineWidth = 1; g.strokeStyle = css('--muted'); g.fillStyle = css('--muted'); g.textAlign = 'left'; g.textBaseline = 'middle';
  for (const n of [1, 3, 6, 9]) {
    g.beginPath(); sel.forEach((i, j) => { const x = A.X(sw[i]), y = A.Y(n * rpm[i] / 60); j ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    const yEnd = n * rpm[sel[sel.length - 1]] / 60; if (yEnd < 1.6) g.fillText(`${n}P`, A.X(25) - 16, A.Y(yEnd) + (n === 1 ? 9 : -7));
  }
  g.setLineDash([]);
  // modes: one colour per family, direct labels
  const fams = [['tower', '--series-1', '1st tower bending'], ['edge1', '--series-2', 'blade edge'], ['flap2', '--series-3', '2nd blade flap']];
  const line = (xs, ys, col, dots = true) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); let on = false;
    xs.forEach((x, i) => { if (ys[i] == null) { on = false; return; } on ? g.lineTo(A.X(x), A.Y(ys[i])) : g.moveTo(A.X(x), A.Y(ys[i])); on = true; }); g.stroke();
    if (dots) { g.fillStyle = col; xs.forEach((x, i) => { if (ys[i] != null) { g.beginPath(); g.arc(A.X(x), A.Y(ys[i]), 2.5, 0, 7); g.fill(); } }); } };
  const label = (txt, y) => { g.fillStyle = css('--ink'); g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(txt, A.X(3) + 4, A.Y(y) - 3); };
  for (const [fam, col, name] of fams) {
    const c = css(col);
    if (fam === 'tower') { const f = (C.tower.FA + C.tower.SS) / 2; line([3, 25], [f, f], c, false); label(`${name} (FA ${C.tower.FA.toFixed(3)}, SS ${C.tower.SS.toFixed(3)} Hz)`, f); continue; }
    const TAG = { BW: 'backward whirl', coll: 'collective', FW: 'forward whirl' };
    const ms = ['BW', 'coll', 'FW'].map(tag => [tag, C.modes[`${fam}_${tag}`]]).filter(([, m]) => m && m.f.some(v => v != null));
    const first = m => m.f.find(v => v != null);
    ms.forEach(([, m]) => line(C.wind, m.f, c));
    const ys = ms.map(([, m]) => first(m)), close = ys.some((y, i) => ys.some((z, j) => i !== j && Math.abs(A.Y(y) - A.Y(z)) < 16));
    if (close) label(`${name}: ${ms.map(([t]) => TAG[t].split(' ')[0]).join(', ')}`, Math.max(...ys));   // one label for a tight bundle
    else ms.forEach(([t, m]) => label(`${name}, ${TAG[t]}`, first(m)));
  }
  // the turbine right now: rotor speed of the replay as 1P and 3P
  if (st.ready) {
    const u = st.val('windRot'), r = st.val('rotSpeed');
    g.strokeStyle = css('--ink'); g.lineWidth = 1; g.beginPath(); g.moveTo(A.X(u), A.m.t); g.lineTo(A.X(u), A.m.t + A.ph); g.stroke();
    for (const n of [1, 3]) { g.fillStyle = css('--accent'); g.strokeStyle = css('--bg'); g.lineWidth = 2; g.beginPath(); g.arc(A.X(u), A.Y(n * r / 60), 5, 0, 7); g.fill(); g.stroke(); }
    p.now.textContent = `${r.toFixed(2)} rpm: 1P ${(r / 60).toFixed(3)} Hz, 3P ${(r / 20).toFixed(3)} Hz`;
  }
}

export async function initAnalysis(base, getter) {
  get = getter;
  S = await fetch(`${base}summary.json?v=2`).then(r => r.json());
  for (const cv of document.querySelectorAll('canvas[data-curve]')) plots.push({ cv, key: cv.dataset.curve, draw: drawCurve, now: cv.closest('figure').querySelector('b') });
  if (S.campbell) for (const cv of document.querySelectorAll('canvas[data-campbell]')) plots.push({ cv, draw: drawCampbell, now: cv.closest('figure').querySelector('b') });
  for (const cv of document.querySelectorAll('canvas[data-del]')) {
    const key = cv.dataset.del, L = S.loads[key], fig = cv.closest('figure');
    fig.querySelector('figcaption span').textContent = `${L.label} (m = ${L.m})`;
    cv.setAttribute('aria-label', `${L.label} damage-equivalent load, Wöhler exponent ${L.m}: ` +
      Object.entries(S.cases).map(([id, c]) => `${CASE_U[id]} m/s ${c.del[key].toFixed(1)} MN m`).join(', '));
    plots.push({ cv, key, draw: drawDEL });
  }
}
export function drawAnalysis() { if (S) for (const p of plots) p.draw(p); }
