// Farm page: hub-height wake maps, wake steering and annual energy of a 74-turbine
// IEA 15 MW offshore wind farm. All numbers are precomputed with FLORIS (farm/tools);
// the flow maps are drawn here from a few numbers per turbine with the same Gauss wake
// formulas FLORIS uses (port of FLORIS 4.7, BSD-3-Clause, see farm/LICENSE-FLORIS.txt).
// No libraries, no third-party requests.

const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const $ = s => document.querySelector(s);
const DEG = Math.PI / 180;
let F = null, BIN = null;              // farm.json, map.bin (Int16)

// ------------------------------------------------------------------ wake model (FLORIS GCH, hub height)
// Precompute per-turbine constants. Velocities are normalised by the free stream (deficits scale with U).
const AL = 0.58, BE = 0.077, KA = 0.38, KB = 0.004;
function prepTurbine(t, D) {
  const Ct = t.ct, TI = t.ti, k = KA * TI + KB, s1 = Math.sqrt(1 - Ct);
  // deflection, with effective yaw (FLORIS flips the sign)
  const ye = -t.eff * DEG, cye = Math.cos(ye), sq = Math.sqrt(1 - Ct * cye);
  const uRd = Ct * cye / (2 * (1 - sq)), u0 = s1;
  const x0d = D * (cye * (1 + sq)) / (Math.SQRT2 * (4 * AL * TI + 2 * BE * (1 - s1)));
  const C0 = 1 - u0, M0 = C0 * (2 - C0), E0 = C0 * C0 - 3 * Math.exp(1 / 12) * C0 + 3 * Math.exp(1 / 3);
  const sz0d = D * 0.5 * Math.sqrt(uRd / (1 + u0)), sy0d = sz0d * cye;
  const th0 = 0.3 * ye / cye * (1 - sq), delta0 = Math.tan(th0) * x0d, sM = Math.sqrt(M0);
  const fc = th0 * E0 / 5.2 * Math.sqrt(sy0d * sz0d / (k * k * M0));
  // velocity deficit, with actual yaw
  const ya = -t.yaw * DEG, cya = Math.cos(ya), uR = Ct / (2 * (1 - s1));
  const sz0 = D * 0.5 * Math.sqrt(uR / (1 + u0)), sy0 = sz0 * cya;
  const x0 = D * cya * (1 + s1) / (Math.SQRT2 * (4 * AL * TI + 2 * BE * (1 - s1)));
  const sn = 0.501 * D * Math.sqrt(Ct / 2);
  return { k, x0d, sy0d, sz0d, delta0, sM, fc, x0, sy0, sz0, sn, cct: Ct * cya, D2: D * D };
}
function deficitAt(X, Y, T) {          // X, Y in the wind frame (wind along +x); T: [{xt, yt, p}]
  let sum = 0;
  for (let i = 0; i < T.length; i++) {
    const t = T[i], p = t.p, dx = X - t.xt;
    if (dx <= 0.1) continue;
    let delta;
    if (dx <= p.x0d) delta = dx / p.x0d * p.delta0;
    else {
      const sy = p.k * (dx - p.x0d) + p.sy0d, sz = p.k * (dx - p.x0d) + p.sz0d;
      const mt = Math.sqrt(sy * sz / (p.sy0d * p.sz0d));
      delta = p.delta0 + (p.fc ? p.fc * Math.log((1.6 + p.sM) * (1.6 * mt - p.sM) / ((1.6 - p.sM) * (1.6 * mt + p.sM))) : 0);
    }
    let sy, sz;
    if (dx < p.x0) { const up = dx / p.x0, dn = 1 - up; sy = dn * p.sn + up * p.sy0; sz = dn * p.sn + up * p.sz0; }
    else { sy = p.k * (dx - p.x0) + p.sy0; sz = p.k * (dx - p.x0) + p.sz0; }
    const dy = Y - t.yt - delta, r2 = dy * dy / (2 * sy * sy);
    if (r2 > 18) continue;
    const dd = Math.min(1, Math.max(0, 1 - p.cct / (8 * sy * sz / p.D2)));
    const c = (1 - Math.sqrt(dd)) * Math.exp(-r2);
    sum += c * c;
  }
  return Math.sqrt(sum);
}
// Turbines in the wind frame for direction wd (FLORIS: wind from wd blows along +x).
function windFrame(xs, ys, wd, rows, D) {
  const th = (wd - 270) * DEG, c = Math.cos(th), s = Math.sin(th);
  return xs.map((x, i) => ({ xt: x * c - ys[i] * s, yt: x * s + ys[i] * c, p: prepTurbine(rows[i], D) }));
}
if (typeof window === 'undefined') { globalThis.__farm = { prepTurbine, deficitAt, windFrame }; }

// ------------------------------------------------------------------ colours
const BLUE = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const RED = ['#fbd5d5', '#f6a8a8', '#ec4647', '#b42526'];
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function ramp(stops) {                 // returns f(0..1) -> [r,g,b]
  const c = stops.map(hex);
  return v => { v = Math.min(1, Math.max(0, v)) * (c.length - 1); const i = Math.min(c.length - 2, Math.floor(v)), f = v - i;
    return [0, 1, 2].map(j => c[i][j] + (c[i + 1][j] - c[i][j]) * f); };
}
// Wake deficit: surface colour at 0 -> dark blue (light mode) / pale blue (dark mode)
let deficitRamp = null;
function makeDeficitRamp() {
  const surf = css('--surface') || (dark() ? '#182028' : '#ffffff');
  deficitRamp = ramp(dark() ? [surf, '#1757ac', '#338ced', '#84b9f3', '#cce3fd'] : [surf, '#cce3fd', '#6aabf1', '#2370cd', '#0e3d7e']);
}
const DEF_MAX = 0.45;                  // colour scale top: 45 % wind speed reduction

// ------------------------------------------------------------------ chart helpers
function setup(cv) {
  const dpr = Math.min(devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.font = '11px Inter, system-ui, sans-serif'; return { g, W, H, dpr };
}
function niceTicks(lo, hi, n = 4) {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= step0);
  const t = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) t.push(+v.toFixed(6)); return t;
}
function axes(g, W, H, xr, yr, xlab, ylab, o = {}) {
  const m = { l: o.l ?? 44, r: 12, t: 10, b: 36 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
  const X = x => m.l + (x - xr[0]) / (xr[1] - xr[0]) * pw, Y = y => m.t + ph - (y - yr[0]) / (yr[1] - yr[0]) * ph;
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1;
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const v of (o.yticks || niceTicks(yr[0], yr[1]))) { g.beginPath(); g.moveTo(m.l, Math.round(Y(v)) + .5); g.lineTo(W - m.r, Math.round(Y(v)) + .5); g.stroke(); g.fillText((o.yfmt || (a => a))(v), m.l - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const v of (o.xticks || niceTicks(xr[0], xr[1], 6))) g.fillText((o.xfmt || (a => a))(v), X(v), H - m.b + 5);
  g.fillText(xlab, m.l + pw / 2, H - 14);
  g.save(); g.translate(10, m.t + ph / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(ylab, 0, 0); g.restore();
  return { X, Y, m, pw, ph };
}
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = d => COMPASS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];
const dirTick = v => ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W', 360: 'N' })[v] ?? v + '°';
const fmt = (v, d = 1) => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });

// one tooltip for the whole page
const tip = typeof document === 'undefined' ? null : Object.assign(document.createElement('div'), { className: 'farm-tip', hidden: true });
function showTip(ev, html) {
  tip.innerHTML = html; tip.hidden = false;
  const r = tip.getBoundingClientRect(), x = ev.clientX + 14, y = ev.clientY + 14;
  tip.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; tip.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
const hideTip = () => { tip.hidden = true; };

// ------------------------------------------------------------------ data access
function mapRows(block, f) {          // per-turbine wake inputs for one flow case
  const b = F.map.blocks[block], [nF, nV, nT] = b.shape, base = b.offset / 2 + f * nV * nT, sc = F.map.scale;
  const rows = [];
  for (let i = 0; i < nT; i++) rows.push({ ct: BIN[base + i] / sc[0], ti: BIN[base + nT + i] / sc[1], yaw: BIN[base + 2 * nT + i] / sc[2],
    eff: BIN[base + 3 * nT + i] / sc[3], P: BIN[base + 4 * nT + i] / sc[4] });
  return rows;
}

// ------------------------------------------------------------------ 1. farm wake map
const S1 = { wd: 240, ws: 9, steer: false };
let mapGeom = null;
function mapCase() {
  const iws = F.map.ws.indexOf(S1.ws);
  if (S1.steer && F.map.steer.ws.includes(S1.ws)) {
    const f = Math.round(S1.wd / 5) % 72; return { rows: mapRows('steer_' + S1.ws, f), wd: f * 5, iws };
  }
  return { rows: mapRows('base_' + S1.ws, S1.wd), wd: S1.wd, iws };
}
function drawFieldImage(g, px0, py0, pw, ph, toMap, T, step, dpr) {
  const w = Math.ceil(pw * dpr / step), h = Math.ceil(ph * dpr / step), img = new ImageData(w, h), d = img.data;
  const { c, s } = T.rot;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [mx, my] = toMap((i + 0.5) * step / dpr, (j + 0.5) * step / dpr);
    const X = mx * c - my * s, Y = mx * s + my * c;
    const v = deficitAt(X, Y, T.list) / DEF_MAX, col = deficitRamp(v), k = (j * w + i) * 4;
    d[k] = col[0]; d[k + 1] = col[1]; d[k + 2] = col[2]; d[k + 3] = 255;
  }
  const off = document.createElement('canvas'); off.width = w; off.height = h; off.getContext('2d').putImageData(img, 0, 0);
  g.imageSmoothingEnabled = true; g.drawImage(off, px0, py0, pw, ph);
}
function rotorLine(g, x, y, wd, yaw, len) {
  // Rotor axis points downwind, turned by the yaw offset (positive yaw pushes the wake to the right
  // looking downwind, as in FLORIS). The disc is drawn perpendicular to it.
  const a = (90 - (wd + 180)) * DEG - yaw * DEG;           // downwind direction, screen math angle (y up)
  const nx = -Math.sin(a), ny = Math.cos(a);
  g.beginPath(); g.moveTo(x - nx * len / 2, y + ny * len / 2); g.lineTo(x + nx * len / 2, y - ny * len / 2); g.stroke();
}
function drawMap() {
  const cv = $('#farm-map'), { g, W, H, dpr } = setup(cv), L = F.layout, cs = mapCase();
  const ext = mapGeom.ext, sc = Math.min(W / (ext[1] - ext[0]), H / (ext[3] - ext[2]));
  const ox = (W - (ext[1] - ext[0]) * sc) / 2, oy = (H - (ext[3] - ext[2]) * sc) / 2;
  const sx = x => ox + (x - ext[0]) * sc, sy = y => oy + (ext[3] - y) * sc;
  mapGeom.sx = sx; mapGeom.sy = sy; mapGeom.sc = sc;
  const th = (cs.wd - 270) * DEG, T = { rot: { c: Math.cos(th), s: Math.sin(th) }, list: windFrame(L.x, L.y, cs.wd, cs.rows, L.D) };
  drawFieldImage(g, 0, 0, W, H, (px, py) => [ext[0] + (px - ox) / sc, ext[3] - (py - oy) / sc], T, S1.fast ? 4 : 2, dpr);
  // site boundary
  g.strokeStyle = css('--muted'); g.setLineDash([4, 4]); g.lineWidth = 1; g.beginPath();
  L.bx.forEach((x, i) => i ? g.lineTo(sx(x), sy(L.by[i])) : g.moveTo(sx(x), sy(L.by[i]))); g.closePath(); g.stroke(); g.setLineDash([]);
  // turbines
  const len = Math.max(L.D * sc * 1.6, 8);
  g.lineCap = 'round';
  cs.rows.forEach((r, i) => {
    const x = sx(L.x[i]), y = sy(L.y[i]);
    g.strokeStyle = css('--surface'); g.lineWidth = 4.5; rotorLine(g, x, y, cs.wd, r.yaw, len);
    g.strokeStyle = i === mapGeom.hover ? css('--accent') : css('--ink'); g.lineWidth = 2; rotorLine(g, x, y, cs.wd, r.yaw, len);
  });
  // wind arrow (top left) and scale bar
  g.save(); g.translate(30, 30); g.rotate(cs.wd * DEG); g.strokeStyle = css('--ink'); g.fillStyle = css('--ink'); g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, -14); g.lineTo(0, 12); g.stroke(); g.beginPath(); g.moveTo(0, 16); g.lineTo(-5, 7); g.lineTo(5, 7); g.closePath(); g.fill(); g.restore();
  g.fillStyle = css('--ink'); g.textAlign = 'left'; g.textBaseline = 'middle'; g.font = '600 12px Inter, system-ui, sans-serif';
  g.fillText(`Wind from ${compass(cs.wd)}`, 52, 30);
  g.font = '11px Inter, system-ui, sans-serif';
  const km = 5, bl = km * 1000 * sc; g.strokeStyle = css('--ink'); g.lineWidth = 2;
  g.beginPath(); g.moveTo(W - 16 - bl, H - 18); g.lineTo(W - 16, H - 18); g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText(`${km} km`, W - 16 - bl / 2, H - 22);
  // north arrow
  g.textAlign = 'right'; g.textBaseline = 'top'; g.fillText('N ↑', W - 14, 12);
  // numbers
  const Pf = F.map.P_free[cs.iws], Ptot = cs.rows.reduce((a, r) => a + r.P, 0);
  $('#farm-power').textContent = fmt(Ptot / 1000, 0) + ' MW';
  $('#farm-eff').textContent = fmt(100 * Ptot / (Pf * cs.rows.length), 1) + ' %';
  $('#farm-free').textContent = fmt(Pf * cs.rows.length / 1000, 0) + ' MW';
  $('#map-dir-out').textContent = `${cs.wd}° (${compass(cs.wd)})`;
  mapGeom.cs = cs;
}
function mapHover(ev) {
  const cv = $('#farm-map'), r = cv.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, L = F.layout;
  let best = -1, bd = 14 * 14;
  L.x.forEach((x, i) => { const d = (mapGeom.sx(x) - mx) ** 2 + (mapGeom.sy(L.y[i]) - my) ** 2; if (d < bd) { bd = d; best = i; } });
  if (best !== mapGeom.hover) { mapGeom.hover = best; schedule(drawMap); }
  if (best < 0) return hideTip();
  const row = mapGeom.cs.rows[best], Pf = F.map.P_free[mapGeom.cs.iws];
  showTip(ev, `<b>Turbine ${best + 1}</b><br>${fmt(row.P / 1000, 1)} MW, ${fmt(100 * row.P / Pf, 0)} % of a turbine in free wind` +
    (Math.abs(row.yaw) > 0.05 ? `<br>Yaw offset ${fmt(row.yaw, 1)}°` : '') + `<br>Turbulence at rotor ${fmt(100 * row.ti, 1)} %`);
}

// farm efficiency vs direction (drag to set the direction)
function drawEffChart() {
  const cv = $('#farm-eff-chart'), { g, W, H } = setup(cv);
  const key = String(S1.ws), eff = F.map.farm_eff[key];
  const lo = Math.floor(Math.min(...eff) * 20) / 20;
  const A = axes(g, W, H, [0, 360], [lo, 1], 'Wind direction', 'Farm efficiency', { xticks: [0, 90, 180, 270, 360], xfmt: dirTick, yfmt: v => Math.round(v * 100) + ' %', l: 58 });
  g.lineWidth = 2; g.lineJoin = 'round';
  g.strokeStyle = css('--series-1'); g.beginPath(); eff.forEach((e, i) => i ? g.lineTo(A.X(i), A.Y(e)) : g.moveTo(A.X(i), A.Y(e))); g.stroke();
  if (S1.steer && F.map.steer.ws.includes(S1.ws)) {
    const iws = F.map.ws.indexOf(S1.ws), Pf = F.map.P_free[iws] * F.layout.n, b = F.map.blocks['steer_' + S1.ws];
    g.strokeStyle = css('--series-2'); g.beginPath();
    for (let f = 0; f <= 72; f++) {
      const base = b.offset / 2 + (f % 72) * 5 * F.layout.n + 4 * F.layout.n; let s = 0;
      for (let i = 0; i < F.layout.n; i++) s += BIN[base + i];
      f ? g.lineTo(A.X(f * 5), A.Y(s / Pf)) : g.moveTo(A.X(0), A.Y(s / Pf));
    }
    g.stroke();
  }
  const wd = mapGeom.cs.wd; g.strokeStyle = css('--ink'); g.lineWidth = 1;
  g.beginPath(); g.moveTo(A.X(wd), A.m.t); g.lineTo(A.X(wd), A.m.t + A.ph); g.stroke();
  g.fillStyle = css('--ink'); g.strokeStyle = css('--surface'); g.lineWidth = 2;
  g.beginPath(); g.arc(A.X(wd), A.Y(eff[wd]), 5, 0, 7); g.fill(); g.stroke();
  cv._A = A;
}
function effPick(ev) {
  const cv = $('#farm-eff-chart'), A = cv._A; if (!A) return;
  const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, wd = Math.round(Math.min(359, Math.max(0, (x - A.m.l) / A.pw * 360)));
  return wd;
}

// ------------------------------------------------------------------ 2. wake steering row
const S2 = { y1: 0, y2: 0 };
function rowCase() {
  const R = F.row, n = R.yaw_grid.length, i1 = R.yaw_grid.indexOf(S2.y1), i2 = R.yaw_grid.indexOf(S2.y2);
  if (S2.opt) return { yaw: R.opt.yaw, ct: R.opt.ct, ti: R.opt.tiT, eff: R.opt.eff, P: R.opt.P };
  const f = i1 * n + i2;
  return { yaw: [S2.y1, S2.y2, 0], ct: R.ct[f], ti: R.tiT[f], eff: R.eff[f], P: R.P[f] };
}
function drawRow() {
  const cv = $('#row-map'), { g, W, H, dpr } = setup(cv), R = F.row, D = F.layout.D, c = rowCase();
  const ext = [-1.5 * D, R.x[2] + 6 * D, -2.2 * D, 2.2 * D], sc = W / (ext[1] - ext[0]);
  const sx = x => (x - ext[0]) * sc, sy = y => H / 2 - y * sc;
  const rows = c.ct.map((ct, i) => ({ ct, ti: c.ti[i], yaw: c.yaw[i], eff: c.eff[i] }));
  const T = { rot: { c: 1, s: 0 }, list: windFrame(R.x, R.y, 270, rows, D) };
  drawFieldImage(g, 0, 0, W, H, (px, py) => [ext[0] + px / sc, (H / 2 - py) / sc], T, 2, dpr);
  g.lineCap = 'round';
  R.x.forEach((x, i) => {
    g.strokeStyle = css('--surface'); g.lineWidth = 6; rotorLine(g, sx(x), sy(0), 270, c.yaw[i], D * sc);
    g.strokeStyle = css('--ink'); g.lineWidth = 3; rotorLine(g, sx(x), sy(0), 270, c.yaw[i], D * sc);
    g.fillStyle = css('--ink'); g.textAlign = 'center'; g.textBaseline = 'top'; g.font = '600 12px Inter, system-ui, sans-serif';
    g.fillText(`T${i + 1}`, sx(x), sy(0) + D * sc / 2 + 8);
  });
  g.font = '11px Inter, system-ui, sans-serif'; g.fillStyle = css('--ink'); g.textAlign = 'left'; g.textBaseline = 'middle';
  g.strokeStyle = css('--ink'); g.lineWidth = 2; g.beginPath(); g.moveTo(14, 18); g.lineTo(44, 18); g.stroke();
  g.beginPath(); g.moveTo(48, 18); g.lineTo(40, 13); g.lineTo(40, 23); g.closePath(); g.fill();
  g.fillText(`Wind ${R.ws} m/s`, 54, 18);
  g.textAlign = 'right'; g.fillText(`${R.spacing_D} rotor diameters apart`, W - 12, 18);
  // power bars
  const base = R.P[(R.yaw_grid.indexOf(0)) * R.yaw_grid.length + R.yaw_grid.indexOf(0)];
  drawRowBars(c.P, base);
  $('#row-y1-out').textContent = `${fmt(c.yaw[0], 1)}°`; $('#row-y2-out').textContent = `${fmt(c.yaw[1], 1)}°`;
  const tot = c.P.reduce((a, b) => a + b, 0), tb = base.reduce((a, b) => a + b, 0), gain = 100 * (tot / tb - 1);
  $('#row-total').textContent = `${fmt(tot / 1000, 2)} MW`;
  $('#row-gain').textContent = `${gain >= 0 ? '+' : '−'}${fmt(Math.abs(gain), 1)} %`;
  drawRowHeat();
}
function drawRowBars(P, base) {
  const cv = $('#row-bars'), { g, W, H } = setup(cv), Pf = F.map.P_free[F.map.ws.indexOf(F.row.ws)];
  const A = axes(g, W, H, [0, 3], [0, Math.ceil(Pf / 1000) + 1], '', 'Power [MW]', { xticks: [] });
  const bw = A.pw / 3;
  P.forEach((p, i) => {
    const x0 = A.m.l + i * bw + bw * 0.22, w = bw * 0.56;
    g.fillStyle = css('--series-1'); const y = A.Y(p / 1000), y0 = A.Y(0);
    g.beginPath(); g.roundRect(x0, y, w, y0 - y, [4, 4, 0, 0]); g.fill();
    // baseline (no yaw) marker
    g.strokeStyle = css('--ink'); g.lineWidth = 2; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(x0 - 4, A.Y(base[i] / 1000)); g.lineTo(x0 + w + 4, A.Y(base[i] / 1000)); g.stroke(); g.setLineDash([]);
    g.fillStyle = css('--ink'); g.textAlign = 'center'; g.textBaseline = 'bottom';
    g.fillText(fmt(p / 1000, 1), x0 + w / 2, Math.min(y, A.Y(base[i] / 1000)) - 4);
    g.textBaseline = 'top'; g.fillStyle = css('--muted'); g.fillText(`T${i + 1}`, x0 + w / 2, A.m.t + A.ph + 6);
  });
}
function gainColor(v) {               // diverging: red (loss) - grey - blue (gain)
  const mid = dark() ? '#383838' : '#efefef';
  const f = v >= 0 ? ramp([mid, ...(dark() ? ['#1757ac', '#338ced', '#84b9f3'] : ['#9dc8f7', '#338ced', '#1757ac'])]) : ramp([mid, ...(dark() ? ['#b42526', '#ec4647', '#f6a8a8'] : ['#f6a8a8', '#ec4647', '#b42526'])]);
  return f(Math.abs(v) / 8);
}
function drawRowHeat() {
  const cv = $('#row-heat'), { g, W, H } = setup(cv), R = F.row, Yg = R.yaw_grid, n = Yg.length;
  const sz = Math.min(W - 60, H - 50), m = { l: Math.max(48, (W - sz) / 2), t: 8 }, cell = sz / n, b0 = R.P[(n * (n - 1)) / 2 + (n - 1) / 2], tb = b0.reduce((a, b) => a + b, 0);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const tot = R.P[i * n + j].reduce((a, b) => a + b, 0), gpct = 100 * (tot / tb - 1);
    const col = gainColor(gpct); g.fillStyle = `rgb(${col.map(Math.round).join(',')})`;
    g.fillRect(m.l + i * cell, m.t + (n - 1 - j) * cell, cell + 0.5, cell + 0.5);
  }
  const sel = c => m.l + (Yg.indexOf(c) + 0.5) * cell, selY = c => m.t + (n - 1 - Yg.indexOf(c) + 0.5) * cell;
  const XY = (a, b) => [m.l + ((a + 30) / 2.5 + 0.5) * cell, m.t + (n - 1 - (b + 30) / 2.5 + 0.5) * cell];
  const opt = R.opt.yaw, [ox, oy] = XY(opt[0], opt[1]);
  g.strokeStyle = css('--ink'); g.lineWidth = 1.5; g.beginPath(); g.moveTo(ox - 5, oy - 5); g.lineTo(ox + 5, oy + 5); g.moveTo(ox + 5, oy - 5); g.lineTo(ox - 5, oy + 5); g.stroke();
  const c = rowCase(), [cx, cy] = XY(c.yaw[0], c.yaw[1]);
  g.strokeStyle = css('--surface'); g.lineWidth = 4; g.beginPath(); g.arc(cx, cy, 6, 0, 7); g.stroke();
  g.strokeStyle = css('--ink'); g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, 6, 0, 7); g.stroke();
  g.fillStyle = css('--muted'); g.font = '11px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
  for (const v of [-30, -15, 0, 15, 30]) { g.fillText(v + '°', XY(v, 0)[0], m.t + sz + 4); }
  g.fillText('Yaw of T1', m.l + sz / 2, m.t + sz + 20);
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const v of [-30, -15, 0, 15, 30]) g.fillText(v + '°', m.l - 6, XY(0, v)[1]);
  g.save(); g.translate(m.l - 40, m.t + sz / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText('Yaw of T2', 0, 0); g.restore();
  cv._hm = { m, cell, n, tb };
}
function heatPick(ev, click) {
  const cv = $('#row-heat'), h = cv._hm; if (!h) return;
  const r = cv.getBoundingClientRect(), i = Math.floor((ev.clientX - r.left - h.m.l) / h.cell), j = h.n - 1 - Math.floor((ev.clientY - r.top - h.m.t) / h.cell);
  if (i < 0 || j < 0 || i >= h.n || j >= h.n) return hideTip();
  const Yg = F.row.yaw_grid, P = F.row.P[i * h.n + j], tot = P.reduce((a, b) => a + b, 0), gp = 100 * (tot / h.tb - 1);
  showTip(ev, `T1 ${Yg[i]}°, T2 ${Yg[j]}°<br><b>${fmt(tot / 1000, 2)} MW</b> (${gp >= 0 ? '+' : '−'}${fmt(Math.abs(gp), 1)} % vs. no yaw)`);
  if (click) { S2.opt = false; S2.y1 = Yg[i]; S2.y2 = Yg[j]; $('#row-y1').value = S2.y1; $('#row-y2').value = S2.y2; schedule(drawRow); }
}

// farm-wide steering gain by direction
function drawSteerChart() {
  const cv = $('#steer-chart'), { g, W, H } = setup(cv), st = F.steer, wsShow = [5, 7, 9];
  const vals = wsShow.map(w => st.gain_pct.map(r => r[st.ws.indexOf(w)]));
  const top = Math.max(1, Math.ceil(Math.max(...vals.flat()) * 2) / 2);
  const A = axes(g, W, H, [0, 360], [0, top], 'Wind direction', 'Farm power gain', { xticks: [0, 90, 180, 270, 360], xfmt: dirTick, yfmt: v => v + ' %', l: 62 });
  g.lineWidth = 2; g.lineJoin = 'round';
  vals.forEach((v, k) => {
    g.strokeStyle = css(`--series-${k + 1}`); g.beginPath();
    v.concat([v[0]]).forEach((e, i) => i ? g.lineTo(A.X(i * 5), A.Y(e)) : g.moveTo(A.X(0), A.Y(e))); g.stroke();
  });
  cv._A = A; cv._vals = vals; cv._ws = wsShow;
}
function steerHover(ev) {
  const cv = $('#steer-chart'), A = cv._A; if (!A) return;
  const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, i = Math.round((x - A.m.l) / A.pw * 72);
  if (i < 0 || i > 72) return hideTip();
  const k = i % 72;
  showTip(ev, `<b>${k * 5}° (${compass(k * 5)})</b><br>` + cv._ws.map((w, j) => `${w} m/s: +${fmt(cv._vals[j][k], 2)} %`).join('<br>'));
}

// ------------------------------------------------------------------ 3. wind rose and AEP
let roseClasses = null;
function drawRose() {
  const cv = $('#rose'), { g, W, H } = setup(cv), Wd = F.wind, n = 12;
  const R = Math.min(W, H) / 2 - 26, cx = W / 2, cy = H / 2, tot = Wd.rose.map(r => r.reduce((a, b) => a + b, 0)), fmax = Math.ceil(Math.max(...tot) * 20) / 20;
  const rad = f => R * Math.sqrt(f / fmax);                       // area-true radius
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1; g.textAlign = 'left'; g.textBaseline = 'bottom';
  const lb = 105 * DEG; g.textBaseline = 'top';
  for (const f of niceTicks(0, fmax, 3).slice(1)) { g.beginPath(); g.arc(cx, cy, rad(f), 0, 7); g.stroke(); g.fillText(Math.round(f * 100) + ' %', cx + (rad(f) + 2) * Math.sin(lb), cy - (rad(f) + 2) * Math.cos(lb)); }
  roseClasses = dark() ? ['#1757ac', '#338ced', '#84b9f3', '#cce3fd'] : ['#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];
  const half = (30 / 2 - 1.5) * DEG;
  for (let s = 0; s < n; s++) {
    const a = (Wd.sectors[s] - 90) * DEG; let acc = 0;
    Wd.rose[s].forEach((f, c) => {
      const r0 = rad(acc), r1 = rad(acc + f); acc += f;
      g.fillStyle = roseClasses[c]; g.beginPath(); g.arc(cx, cy, r1, a - half, a + half); g.arc(cx, cy, Math.max(r0, 0.01), a + half, a - half, true); g.closePath(); g.fill();
      g.strokeStyle = css('--surface'); g.lineWidth = 1; g.stroke();
    });
    if (s === roseHover) { g.strokeStyle = css('--ink'); g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, rad(acc) + 3, a - half, a + half); g.stroke(); }
  }
  g.fillStyle = css('--ink'); g.font = '600 12px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([t, d]) => g.fillText(t, cx + (R + 14) * Math.sin(d * DEG), cy - (R + 14) * Math.cos(d * DEG)));
  cv._g = { cx, cy, R };
  const lg = $('#rose-legend'); if (!lg.childElementCount) lg.innerHTML = Wd.classes.map((c, i) => `<span><i data-k="${i}"></i>${c[0]}–${c[1] > 25 ? 25 : c[1]} m/s</span>`).join('');
  lg.querySelectorAll('i').forEach(el => { el.style.background = roseClasses[+el.dataset.k]; });
}
let roseHover = -1;
function roseMove(ev) {
  const cv = $('#rose'), G = cv._g, r = cv.getBoundingClientRect(), dx = ev.clientX - r.left - G.cx, dy = ev.clientY - r.top - G.cy;
  const d = (Math.atan2(dx, -dy) / DEG + 360) % 360, s = Math.round(d / 30) % 12;
  const hit = Math.hypot(dx, dy) < G.R + 10 ? s : -1;
  if (hit !== roseHover) { roseHover = hit; schedule(drawRose); schedule(drawSectorChart); }
  if (hit < 0) return hideTip();
  const Wd = F.wind, A = F.aep, f = Wd.freq[s];
  showTip(ev, `<b>Wind from ${Wd.sectors[s]}° (${compass(Wd.sectors[s])})</b><br>${fmt(100 * f, 1)} % of the year, mean ${fmt(Wd.mean_ws[s], 1)} m/s<br>` +
    `Energy ${fmt(A.sector_net[s] / 1000, 2)} TWh, wake loss ${fmt(100 * (1 - A.sector_net[s] / A.sector_gross[s]), 1)} %`);
}
function drawSectorChart() {
  const cv = $('#sector-chart'), { g, W, H } = setup(cv), A = F.aep, n = 12;
  const top = Math.ceil(Math.max(...A.sector_gross) / 1000 * 2) / 2;
  const X = axes(g, W, H, [0, n], [0, top], 'Wind from', 'Energy per year [TWh]', { xticks: [], l: 46 });
  const bw = X.pw / n;
  for (let s = 0; s < n; s++) {
    const x0 = X.m.l + s * bw + bw * 0.16, w = bw * 0.68, yg = X.Y(A.sector_gross[s] / 1000), yn = X.Y(A.sector_net[s] / 1000), y0 = X.Y(0);
    g.fillStyle = css('--series-1'); g.beginPath(); g.roundRect(x0, yn, w, y0 - yn, [4, 4, 0, 0]); g.fill();
    g.strokeStyle = css('--series-2'); g.lineWidth = 2; g.beginPath(); g.moveTo(x0, yg); g.lineTo(x0 + w, yg); g.stroke();
    if (s === roseHover) { g.strokeStyle = css('--ink'); g.lineWidth = 1; g.strokeRect(x0 - 3, yg - 4, w + 6, y0 - yg + 4); }
    g.fillStyle = css('--muted'); g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(compass(F.wind.sectors[s]), x0 + w / 2, X.m.t + X.ph + 5);
  }
  cv._X = X;
}
function sectorMove(ev) {
  const cv = $('#sector-chart'), X = cv._X; if (!X) return;
  const r = cv.getBoundingClientRect(), s = Math.floor((ev.clientX - r.left - X.m.l) / (X.pw / 12));
  const hit = s >= 0 && s < 12 ? s : -1;
  if (hit !== roseHover) { roseHover = hit; schedule(drawRose); schedule(drawSectorChart); }
  if (hit < 0) return hideTip();
  const A = F.aep;
  showTip(ev, `<b>Wind from ${F.wind.sectors[s]}° (${compass(F.wind.sectors[s])})</b><br>Without wakes ${fmt(A.sector_gross[s] / 1000, 2)} TWh<br>With wakes ${fmt(A.sector_net[s] / 1000, 2)} TWh (−${fmt(100 * (1 - A.sector_net[s] / A.sector_gross[s]), 1)} %)`);
}
let lossGeom = null;
function drawLossMap() {
  const cv = $('#loss-map'), { g, W, H } = setup(cv), L = F.layout, A = F.aep;
  const ext = mapGeom.extL, sc = Math.min(W / (ext[1] - ext[0]), H / (ext[3] - ext[2]));
  const ox = (W - (ext[1] - ext[0]) * sc) / 2, oy = (H - (ext[3] - ext[2]) * sc) / 2;
  const sx = x => ox + (x - ext[0]) * sc, sy = y => oy + (ext[3] - y) * sc;
  const loss = A.turbine_net.map((v, i) => 100 * (1 - v / A.turbine_gross[i])), lmax = Math.ceil(Math.max(...loss) / 2) * 2;
  const rp = ramp(dark() ? ['#1757ac', '#338ced', '#84b9f3', '#cce3fd'] : ['#cce3fd', '#6aabf1', '#2370cd', '#0e3d7e']);
  g.strokeStyle = css('--muted'); g.setLineDash([4, 4]); g.lineWidth = 1; g.beginPath();
  L.bx.forEach((x, i) => i ? g.lineTo(sx(x), sy(L.by[i])) : g.moveTo(sx(x), sy(L.by[i]))); g.closePath(); g.stroke(); g.setLineDash([]);
  L.x.forEach((x, i) => {
    const c = rp(loss[i] / lmax); g.fillStyle = `rgb(${c.map(Math.round).join(',')})`;
    g.strokeStyle = i === lossGeom?.hover ? css('--ink') : css('--surface'); g.lineWidth = 2;
    g.beginPath(); g.arc(sx(x), sy(L.y[i]), 6.5, 0, 7); g.fill(); g.stroke();
  });
  g.fillStyle = css('--ink'); g.textAlign = 'right'; g.textBaseline = 'top'; g.fillText('N ↑', W - 6, 4);
  lossGeom = { ...(lossGeom || {}), sx, sy, loss, lmax };
  const leg = $('#loss-legend');
  leg.style.background = `linear-gradient(90deg, ${[0, .33, .67, 1].map(v => `rgb(${rp(v).map(Math.round).join(',')})`).join(',')})`;
  $('#loss-max').textContent = lmax + ' %';
}
function lossHover(ev) {
  const cv = $('#loss-map'), r = cv.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, L = F.layout, A = F.aep;
  let best = -1, bd = 12 * 12;
  L.x.forEach((x, i) => { const d = (lossGeom.sx(x) - mx) ** 2 + (lossGeom.sy(L.y[i]) - my) ** 2; if (d < bd) { bd = d; best = i; } });
  if (best !== lossGeom.hover) { lossGeom.hover = best; schedule(drawLossMap); }
  if (best < 0) return hideTip();
  showTip(ev, `<b>Turbine ${best + 1}</b><br>${fmt(A.turbine_net[best], 1)} GWh per year<br>Wake loss ${fmt(lossGeom.loss[best], 1)} %<br>Capacity factor ${fmt(100 * A.turbine_net[best] / (15 * 8.76), 1)} %`);
}

// ------------------------------------------------------------------ scheduling and wiring
const queued = new Set();
function schedule(fn) { if (!queued.size) requestAnimationFrame(() => { const q = [...queued]; queued.clear(); q.forEach(f => f()); }); queued.add(fn); }
// While the direction is being dragged, draw the map at a coarser resolution, then refine.
let fullTimer = 0;
function fastThenFull() {
  S1.fast = true; schedule(drawMap); schedule(drawEffChart);
  clearTimeout(fullTimer); fullTimer = setTimeout(() => { S1.fast = false; schedule(drawMap); }, 180);
}
function drawAll() { makeDeficitRamp(); [drawMap, drawEffChart, drawRow, drawSteerChart, drawRose, drawSectorChart, drawLossMap].forEach(schedule); }

function fillNumbers() {
  const A = F.aep, Wd = F.wind, L = F.layout, cap = A.capacity_MW;
  const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  set('aep-gross', fmt(A.gross_GWh / 1000, 2) + ' TWh');
  set('aep-net', fmt(A.net_GWh / 1000, 2) + ' TWh');
  set('aep-loss', fmt(100 * (1 - A.net_GWh / A.gross_GWh), 1) + ' %');
  set('aep-cf', fmt(100 * A.net_GWh / (cap * A.hours / 1000), 1) + ' %');
  set('aep-steer', fmt(100 * (A.steer_GWh / A.net_GWh - 1), 2) + ' %');
  set('wind-mean', fmt(Wd.mean_ws_all, 1));
  set('layout-spacing', fmt(L.nearest_D, 0));
  set('aep-tp-loss', fmt(100 * (1 - A.turbopark_GWh / A.gross_GWh), 1) + ' %');
  set('aep-1deg', fmt(100 * (1 - A.net_GWh_1deg / A.gross_GWh_1deg), 1) + ' %');
  set('row-opt', F.row.opt.yaw.slice(0, 2).map(v => fmt(v, 1) + '°').join(' and '));
  const b0 = F.row.P[(F.row.yaw_grid.length ** 2 - 1) / 2].reduce((a, b) => a + b, 0), bo = F.row.opt.P.reduce((a, b) => a + b, 0);
  set('row-opt-gain', fmt(100 * (bo / b0 - 1), 1) + ' %');
  const tb = document.getElementById('sector-table');
  if (tb) tb.innerHTML = Wd.sectors.map((d, s) => `<tr><td>${d}° (${compass(d)})</td><td>${fmt(100 * Wd.freq[s], 1)} %</td><td>${fmt(Wd.A_hub[s], 2)}</td><td>${fmt(Wd.k[s], 2)}</td><td>${fmt(Wd.mean_ws[s], 1)}</td><td>${fmt(A.sector_gross[s], 0)}</td><td>${fmt(A.sector_net[s], 0)}</td><td>${fmt(100 * (1 - A.sector_net[s] / A.sector_gross[s]), 1)} %</td></tr>`).join('');
}

async function init() {
  document.body.appendChild(tip);
  const [j, b] = await Promise.all([fetch('farm/data/farm.json?v=1').then(r => r.json()), fetch('farm/data/map.bin?v=1').then(r => r.arrayBuffer())]);
  F = j; BIN = new Int16Array(b);
  // map extents: site boundary plus room for the wakes
  const L = F.layout, xs = L.bx.concat(L.x), ys = L.by.concat(L.y), pad = 2500;
  mapGeom = { ext: [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad], hover: -1 };
  mapGeom.extL = [Math.min(...xs) - 400, Math.max(...xs) + 400, Math.min(...ys) - 400, Math.max(...ys) + 400];
  fillNumbers();
  document.querySelectorAll('[data-status]').forEach(el => { el.hidden = true; });

  // section 1 controls
  const dir = $('#map-dir');
  dir.addEventListener('input', () => { S1.wd = +dir.value; fastThenFull(); });
  document.querySelectorAll('#map-ws button').forEach(bt => bt.addEventListener('click', () => {
    S1.ws = +bt.dataset.ws; document.querySelectorAll('#map-ws button').forEach(x => x.setAttribute('aria-pressed', x === bt));
    const can = F.map.steer.ws.includes(S1.ws), st = $('#map-steer'); st.disabled = !can; if (!can) { st.checked = false; S1.steer = false; }
    $('#map-steer-note').hidden = can; schedule(drawMap); schedule(drawEffChart);
  }));
  $('#map-steer').addEventListener('change', e => { S1.steer = e.target.checked; $('#eff-key-steer').hidden = !S1.steer; schedule(drawMap); schedule(drawEffChart); });
  const map = $('#farm-map'); map.addEventListener('pointermove', mapHover); map.addEventListener('pointerleave', () => { mapGeom.hover = -1; hideTip(); schedule(drawMap); });
  const ec = $('#farm-eff-chart'); let drag = false;
  const pick = ev => { const wd = effPick(ev); if (wd == null) return; S1.wd = wd; dir.value = wd; fastThenFull(); };
  ec.addEventListener('pointerdown', ev => { drag = true; ec.setPointerCapture(ev.pointerId); pick(ev); });
  ec.addEventListener('pointermove', ev => { if (drag) pick(ev); else { const wd = effPick(ev); const e = F.map.farm_eff[String(S1.ws)][wd]; if (wd != null) showTip(ev, `<b>${wd}° (${compass(wd)})</b><br>Farm efficiency ${fmt(100 * e, 1)} %<br><span class="tip-hint">Click to show this direction</span>`); } });
  ec.addEventListener('pointerup', () => { drag = false; }); ec.addEventListener('pointerleave', hideTip);

  // section 2 controls
  const y1 = $('#row-y1'), y2 = $('#row-y2');
  const upd = () => { S2.opt = false; S2.y1 = +y1.value; S2.y2 = +y2.value; schedule(drawRow); };
  y1.addEventListener('input', upd); y2.addEventListener('input', upd);
  $('#row-opt-btn').addEventListener('click', () => { S2.opt = true; y1.value = Math.round(F.row.opt.yaw[0] / 2.5) * 2.5; y2.value = Math.round(F.row.opt.yaw[1] / 2.5) * 2.5; schedule(drawRow); });
  $('#row-reset').addEventListener('click', () => { y1.value = 0; y2.value = 0; upd(); });
  const hm = $('#row-heat'); hm.addEventListener('pointermove', ev => heatPick(ev, ev.buttons === 1)); hm.addEventListener('pointerdown', ev => heatPick(ev, true)); hm.addEventListener('pointerleave', hideTip);
  const sc = $('#steer-chart'); sc.addEventListener('pointermove', steerHover); sc.addEventListener('pointerleave', hideTip);

  // section 3
  const ro = $('#rose'); ro.addEventListener('pointermove', roseMove); ro.addEventListener('pointerleave', () => { roseHover = -1; hideTip(); schedule(drawRose); schedule(drawSectorChart); });
  const sct = $('#sector-chart'); sct.addEventListener('pointermove', sectorMove); sct.addEventListener('pointerleave', () => { roseHover = -1; hideTip(); schedule(drawRose); schedule(drawSectorChart); });
  const lm = $('#loss-map'); lm.addEventListener('pointermove', lossHover); lm.addEventListener('pointerleave', () => { lossGeom.hover = -1; hideTip(); schedule(drawLossMap); });

  drawAll();
  new ResizeObserver(drawAll).observe(document.querySelector('main'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawAll);
}
if (typeof window !== 'undefined') init().catch(e => { console.error(e); document.querySelectorAll('[data-status]').forEach(el => { el.textContent = 'Could not load the farm data.'; }); });
