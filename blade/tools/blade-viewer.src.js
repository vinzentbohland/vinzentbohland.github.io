// Blade page: 3D viewer of the IEA-15-240-RWT blade FE model (layup, spanwise strain, buckling modes) and the
// 2D charts next to it. Source of blade/blade.min.js; bundle with:
//   esbuild blade/tools/blade-viewer.src.js --bundle --minify --format=esm --outfile=blade/blade.min.js
// Data: blade/data/blade.json + blade.bin, written by blade/tools/fem_export.py from the CalculiX results.
// Blade frame (ElastoDyn b): x flapwise (downwind, suction side), y toward the trailing edge, z along the span.
// three.js frame: X = span, Y = flapwise, Z = toward the trailing edge.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const BASE = 'blade/data/';
const $ = s => document.querySelector(s);
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const fmt = (v, d = 1) => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
const CASES = { U12: 'Turbulent wind, 12 m/s', ECD: 'Extreme gust (ECD)', PARK: 'Parked, 50-year storm' };
let D = null, BIN = null;
const S = { view: 'layup', cas: 'U12', deform: true, sec: 0.25 };

// ------------------------------------------------------------------ data
function arr(d) {
  const T = { int16: Int16Array, uint16: Uint16Array, uint8: Uint8Array, float32: Float32Array }[d.dtype];
  const n = d.shape.reduce((a, b) => a * b, 1);
  return new T(BIN, d.offset, n);
}
const deq = (d, q) => { const a = arr(d), o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = d.lo + (a[i] + 32768) / 65535 * d.span; return o; };

// ------------------------------------------------------------------ colours
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
function ramp(stops) {
  const c = stops.map(hex);
  return v => { v = Math.min(1, Math.max(0, v)) * (c.length - 1); const i = Math.min(c.length - 2, Math.floor(v)), f = v - i;
    return [0, 1, 2].map(j => c[i][j] + (c[i + 1][j] - c[i][j]) * f); };
}
// diverging: compression blue, tension red (same hues as the Farm page)
function divRamp() {
  const mid = dark() ? '#2a333d' : '#eef1f3';
  return ramp(['#0e3d7e', '#2370cd', '#6aabf1', mid, '#f6a8a8', '#ec4647', '#b42526']);
}
const MATC = () => ({ 0: css('--muted') ? (dark() ? '#7d8994' : '#c3cad1') : '#c3cad1', 1: dark() ? '#e4e9ee' : '#17212b',
  2: css('--series-3') || '#00b894', 3: css('--series-2') || '#f47230' });
const MATNAME = { 0: 'Glass skin only', 1: 'Carbon spar cap', 2: 'Glass UD reinforcement', 3: 'Foam sandwich core' };

// ------------------------------------------------------------------ 3D viewer
let renderer, scene, camera, controls, mesh, geo, ring, base, nrm, colors, raf = 0, t0 = performance.now();
function initViewer() {
  const cv = $('#blade-canvas');
  renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(30, 2, 0.5, 2000);
  controls = new OrbitControls(camera, cv); controls.enableDamping = true; controls.addEventListener('change', () => request());
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
  const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(30, 80, 60); scene.add(dl);
  const dl2 = new THREE.DirectionalLight(0xffffff, 0.5); dl2.position.set(-40, -60, -30); scene.add(dl2);
  const NR = D.nrows, NC = D.ncol, P = deq(D.pos), n = NR * NC;
  base = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { base[3 * i] = P[3 * i + 2]; base[3 * i + 1] = P[3 * i]; base[3 * i + 2] = P[3 * i + 1]; }
  const idx = [];
  for (let r = 0; r < NR - 1; r++) for (let c = 0; c < NC; c++) {
    const a = r * NC + c, b = r * NC + (c + 1) % NC, d = a + NC, e = b + NC;
    idx.push(a, d, e, a, e, b);
  }
  // tip cap
  geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(base.slice(), 3));
  colors = new Float32Array(n * 3); geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(idx); geo.computeVertexNormals();
  nrm = geo.getAttribute('normal').array.slice();
  mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.0, side: THREE.DoubleSide }));
  scene.add(mesh);
  ring = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: css('--accent') }));
  ring.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NC * 3), 3));
  scene.add(ring);
  camera.position.set(52, 38, 95); controls.target.set(52, 0, 0); controls.update();
  new ResizeObserver(() => request()).observe(cv);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { ring.material.color.set(css('--accent')); updateColors(); drawAll(); });
}
function request() { if (!raf) raf = requestAnimationFrame(frame); }
function frame() {
  raf = 0;
  const cv = renderer.domElement, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * renderer.getPixelRatio()) || cv.height !== Math.round(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  if (S.view === 'buckle') { updateShape(); raf = requestAnimationFrame(frame); }
  controls.update(); renderer.render(scene, camera);
}
let cache = {};
function field(c, k) { const key = c + k; return cache[key] || (cache[key] = deq(D.cases[c][k])); }
function updateShape() {
  const p = geo.getAttribute('position').array, n = base.length / 3, c = D.cases[S.cas];
  if (S.view === 'strain' && S.deform) {
    const u = field(S.cas, 'disp');
    for (let i = 0; i < n; i++) { p[3 * i] = base[3 * i] + u[3 * i + 2]; p[3 * i + 1] = base[3 * i + 1] + u[3 * i]; p[3 * i + 2] = base[3 * i + 2] + u[3 * i + 1]; }
  } else if (S.view === 'buckle') {
    const m = field(S.cas, 'mode'), a = 0.35 * Math.sin((performance.now() - t0) / 1000 * 2.4);
    for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) p[3 * i + j] = base[3 * i + j] + a * m[i] * nrm[3 * i + j];
  } else p.set(base);
  geo.getAttribute('position').needsUpdate = true; geo.computeVertexNormals();
  updateRing();
}
function updateColors() {
  const n = base.length / 3;
  if (S.view === 'layup') {
    const cl = arr(D.cls), M = MATC(), map = {}; for (const k in M) map[k] = hex(M[k]);
    for (let i = 0; i < n; i++) colors.set(map[cl[i]], 3 * i);
  } else {
    const k = S.view === 'strain' ? 'strain' : 'mode', f = field(S.cas, k), R = divRamp();
    const s = S.view === 'strain' ? strainScale() : 1;
    for (let i = 0; i < n; i++) colors.set(R(0.5 + 0.5 * f[i] / s), 3 * i);
  }
  geo.getAttribute('color').needsUpdate = true;
  legend();
}
function strainScale() { return Math.max(...Object.keys(CASES).map(c => Math.max(D.cases[c].peak_t.v, -D.cases[c].peak_c.v))); }
function rowAt(sp) { let b = 0; D.span.forEach((s, i) => { if (Math.abs(s - sp) < Math.abs(D.span[b] - sp)) b = i; }); return b; }
function updateRing() {
  const r = rowAt(S.sec), p = geo.getAttribute('position').array, q = ring.geometry.getAttribute('position').array, NC = D.ncol;
  for (let c = 0; c < NC; c++) for (let j = 0; j < 3; j++) q[3 * c + j] = p[3 * (r * NC + c) + j] + (j === 0 ? 0.02 : 0);
  ring.geometry.getAttribute('position').needsUpdate = true; ring.geometry.computeBoundingSphere();
}
function legend() {
  const L = $('#blade-legend');
  if (S.view === 'layup') {
    const M = MATC();
    L.innerHTML = Object.keys(MATNAME).map(k => `<span><i style="background:${M[k]}"></i>${MATNAME[k]}</span>`).join('');
  } else if (S.view === 'strain') {
    const s = strainScale() * 100;
    L.innerHTML = `<span class="farm-gradient"><b>−${fmt(s, 2)} %</b><i style="background:linear-gradient(90deg,#0e3d7e,#6aabf1,${dark() ? '#2a333d' : '#eef1f3'},#f6a8a8,#b42526)"></i><b>+${fmt(s, 2)} %</b></span><span>spanwise strain, outer surface (blue compression, red tension)</span>`;
  } else {
    L.innerHTML = `<span>First buckling mode of this load case, exaggerated: skin moving outward (red) and inward (blue)</span>`;
  }
}

// ------------------------------------------------------------------ 2D: cross-section
function setup(cv) {
  const dpr = Math.min(devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.font = '11px Inter, system-ui, sans-serif'; return { g, W, H };
}
function plyColor(E) {           // by axial modulus of the ply (GPa): carbon, glass UD, glass triax/biax, foam
  const M = MATC();
  if (E > 60) return M[1]; if (E > 33) return M[2]; if (E < 2) return M[3]; return dark() ? '#7d8994' : '#c3cad1';
}
function drawSection() {
  const cv = $('#sec-canvas'), { g, W, H } = setup(cv), L = D.layup, NC = D.ncol, NE = L.nel;
  const P = deq(D.pos), r = Math.min(rowAt(S.sec), D.nrows - 2), er = r;
  const pt = (rr, c) => { const i = 3 * (rr * NC + ((c % NC) + NC) % NC); return [P[i], P[i + 1]]; };   // [x_b, y_b]
  const mid = c => { const a = pt(r, c), b = pt(r + 1, c); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
  const pts = []; for (let c = 0; c < NC; c++) pts.push(mid(c));
  let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9;
  for (const [x, y] of pts) { xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
  const pad = 18, sc = Math.min((W - 2 * pad) / (ymax - ymin), (H - 2 * pad) / (xmax - xmin));
  // screen: leading edge left (y_b negative), suction side up (x_b positive)
  const SX = y => (W - (ymax - ymin) * sc) / 2 + (y - ymin) * sc, SY = x => H / 2 - (x - (xmin + xmax) / 2) * sc;
  const ex = +$('#sec-exag').value;
  const T = arr(L.t), E = arr(L.E), CL = arr(L.cls), M = MATC(), skinC = dark() ? '#7d8994' : '#c3cad1';
  // plies, element by element, drawn inward from the outer surface
  const nrmAt = c => { const a = pts[(c - 1 + NC) % NC], b = pts[(c + 1) % NC]; let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1;
    return [ty / l, -tx / l]; };                // inward normal in (x_b, y_b) for the TE->suction->LE->pressure order
  const depth = []; for (let c = 0; c < NC; c++) depth.push([0, 0, 0, 0]);
  for (let e = 0; e < NE; e++) {
    const k = 3 * (er * NE + e); const tk = [T[k + 2], T[k + 1], T[k]].map(v => v * 1e-4), Ek = [E[k + 2], E[k + 1], E[k]].map(v => v / 10);
    for (const c of [2 * e, 2 * e + 1, 2 * e + 2]) { let z = 0; for (let j = 0; j < 3; j++) { z += tk[j]; depth[c % NC][j + 1] = Math.max(depth[c % NC][j + 1], 0) * 0 + z; } }
    for (let j = 0; j < 3; j++) {
      g.beginPath();
      const cs = [2 * e, 2 * e + 1, 2 * e + 2];
      const z0 = tk.slice(0, j).reduce((a, b) => a + b, 0) * ex, z1 = z0 + tk[j] * ex;
      cs.forEach((c, i) => { const p = pts[c % NC], n = nrmAt(c % NC); const X = SX(p[1] + n[1] * z0), Y = SY(p[0] + n[0] * z0); i ? g.lineTo(X, Y) : g.moveTo(X, Y); });
      cs.slice().reverse().forEach(c => { const p = pts[c % NC], n = nrmAt(c % NC); g.lineTo(SX(p[1] + n[1] * z1), SY(p[0] + n[0] * z1)); });
      g.closePath(); g.fillStyle = g.strokeStyle = j === 1 ? (CL[er * NE + e] ? M[CL[er * NE + e]] : skinC) : skinC; g.lineWidth = 0.6; g.fill(); g.stroke();
    }
  }
  // webs
  const [wr0, wr1] = L.web_rows;
  if (2 * er >= wr0 && 2 * er + 2 <= wr1 + 1) {
    L.web_cols.forEach(([cs, cp], w) => {
      const A = pts[cs % NC], Bp = pts[cp % NC], ia = cs % NC, ib = cp % NC;
      const na = nrmAt(ia), nb = nrmAt(ib), ka = 3 * (er * NE + Math.min(NE - 1, ia >> 1)), kb = 3 * (er * NE + Math.min(NE - 1, ib >> 1));
      const da = (T[ka] + T[ka + 1] + T[ka + 2]) * 1e-4 * ex, db = (T[kb] + T[kb + 1] + T[kb + 2]) * 1e-4 * ex;
      // web_t holds NW = 4 elements across the web per element row
      const ie = Math.max(0, Math.min(4 * (er - (wr0 >> 1)), L.web_t[w].length - 1)), t = L.web_t[w][ie] || 0.04;
      g.strokeStyle = MATC()[3]; g.lineWidth = Math.max(2, t * sc * ex);
      g.beginPath(); g.moveTo(SX(A[1] + na[1] * da), SY(A[0] + na[0] * da)); g.lineTo(SX(Bp[1] + nb[1] * db), SY(Bp[0] + nb[0] * db)); g.stroke();
    });
  }
  // outline
  g.strokeStyle = css('--ink'); g.lineWidth = 1; g.beginPath();
  pts.forEach(([x, y], i) => i ? g.lineTo(SX(y), SY(x)) : g.moveTo(SX(y), SY(x))); g.closePath(); g.stroke();
  g.fillStyle = css('--muted'); g.textAlign = 'left'; g.textBaseline = 'top';
  g.fillText('leading edge', 6, H / 2 - 6); g.textAlign = 'right'; g.fillText('trailing edge', W - 6, H / 2 - 6);
  g.textAlign = 'center'; g.fillText('suction side (downwind)', W / 2, 4); g.textBaseline = 'bottom'; g.fillText('pressure side (upwind)', W / 2, H - 4);
  // numbers
  const chord = Math.max(...pts.map(p => Math.hypot(p[0] - pts[NC / 2][0], p[1] - pts[NC / 2][1])));
  const capE = 17, kc = 3 * (er * NE + capE);
  $('#sec-z').textContent = `${fmt(D.z[r] + (D.z[r + 1] - D.z[r]) / 2, 1)} m from the root`;
  $('#sec-chord').textContent = fmt(chord, 2) + ' m';
  $('#sec-depth').textContent = fmt((xmax - xmin), 2) + ' m';
  $('#sec-cap').textContent = fmt(T[kc + 1] / 10, 0) + ' mm';
  $('#sec-skin').textContent = fmt((T[kc + 2] + T[kc]) / 10, 0) + ' mm';
}

// ------------------------------------------------------------------ 2D: strain along the span
function niceTicks(lo, hi, n = 4) {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= step0);
  const t = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) t.push(+v.toFixed(6)); return t;
}
function axes(g, W, H, xr, yr, xlab, ylab, o = {}) {
  const m = { l: 48, r: 12, t: 10, b: 36 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
  const X = x => m.l + (x - xr[0]) / (xr[1] - xr[0]) * pw, Y = y => m.t + ph - (y - yr[0]) / (yr[1] - yr[0]) * ph;
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1; g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const v of niceTicks(yr[0], yr[1])) { g.beginPath(); g.moveTo(m.l, Math.round(Y(v)) + .5); g.lineTo(W - m.r, Math.round(Y(v)) + .5); g.stroke(); g.fillText((o.yfmt || (a => a))(v), m.l - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const v of niceTicks(xr[0], xr[1], 6)) g.fillText(v, X(v), H - m.b + 5);
  g.fillText(xlab, m.l + pw / 2, H - 14);
  g.save(); g.translate(10, m.t + ph / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(ylab, 0, 0); g.restore();
  return { X, Y };
}
function drawStrain() {
  const cv = $('#strain-chart'), { g, W, H } = setup(cv), z = D.z, s = strainScale() * 100 * 1.1;
  const { X, Y } = axes(g, W, H, [0, 117], [-s, s], 'distance from the blade root (m)', 'spanwise strain (%)', { yfmt: v => fmt(v, 2) });
  const keys = ['U12', 'ECD', 'PARK'], col = [css('--series-1'), css('--series-2'), css('--series-3')];
  keys.forEach((k, i) => {
    const c = D.cases[k];
    for (const f of ['strain_max', 'strain_min']) {
      g.strokeStyle = col[i]; g.lineWidth = k === S.cas ? 2.5 : 1.2; g.globalAlpha = k === S.cas ? 1 : 0.55; g.beginPath();
      let on = false; c[f].forEach((v, j) => { if (v == null) { on = false; return; } on ? g.lineTo(X(z[j]), Y(v * 100)) : g.moveTo(X(z[j]), Y(v * 100)); on = true; }); g.stroke();
    }
  });
  g.globalAlpha = 1; g.strokeStyle = css('--muted'); g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(117), Y(0)); g.stroke();
}

// ------------------------------------------------------------------ numbers
function caseNumbers() {
  const c = D.cases[S.cas];
  $('#st-tip').textContent = fmt(c.tip.fe_dx, 1) + ' m';
  $('#st-tip-of').textContent = `OpenFAST: ${fmt(c.tip.of_dx, 1)} m`;
  $('#st-root').textContent = fmt(Math.hypot(c.root_of.Mx, c.root_of.My) / 1e6, 1) + ' MN m';
  $('#st-tens').textContent = '+' + fmt(c.peak_t.v * 100, 2) + ' %';
  $('#st-tens-at').textContent = `at ${fmt(c.peak_t.z, 0)} m, ${region(c.peak_t.col)}`;
  $('#st-comp').textContent = '−' + fmt(-c.peak_c.v * 100, 2) + ' %';
  $('#st-comp-at').textContent = `at ${fmt(c.peak_c.z, 0)} m, ${region(c.peak_c.col)}`;
  $('#bk-lam').textContent = fmt(c.lam, 2);
  $('#bk-at').textContent = `at ${fmt(c.mode_at.z, 0)} m, ${region(c.mode_at.col)}`;
  $('#case-desc').textContent = `${CASES[S.cas]} · t = ${fmt(c.of.time, 1)} s · pitch ${fmt(c.of.pitch, 1)}° · ${fmt(c.of.rpm, 1)} rpm`;
}
function region(col) {
  const [w0, w1] = D.layup.web_cols, NC = D.ncol;     // [ss, ps] node columns of web0 (front) and web1 (rear)
  if (col < w1[0] || col > w1[1]) return (col < NC / 2 ? 'suction' : 'pressure') + '-side trailing-edge panel';
  if (col <= w0[0]) return 'suction-side spar cap';
  if (col >= w0[1]) return 'pressure-side spar cap';
  return (col < NC / 2 ? 'suction' : 'pressure') + '-side leading-edge panel';
}
function regionTable() {
  const all = D.cases.U12.scan; if (!all || !all.length) return;
  const top = Math.max(...all.map(f => f.lam));
  const sc = all.filter(f => f.z == null || f.z < 0.97 * 117);   // outer 3 m: tip closure, not judged (as for strain)
  const groups = [
    ['Spar caps', f => f.part === 'spar cap'],
    ['Leading-edge panels', f => f.part === 'leading-edge panel'],
    ['Trailing-edge panels, inner 85 % of the span', f => f.part === 'trailing-edge panel' && f.z < 0.85 * 117],
    ['Trailing-edge panels, outer 15 %', f => f.part === 'trailing-edge panel' && f.z >= 0.85 * 117],
    ['Shear webs', f => f.part === 'web']];
  const rows = groups.map(([name, fn]) => { const m = sc.filter(fn).sort((a, b) => a.lam - b.lam)[0];
    return `<tr><td>${name}</td><td>${m ? '<b>' + fmt(m.lam, 2) + '</b>' : 'above ' + fmt(top, 1)}</td><td>${m && m.z != null ? `${m.side} side, ${fmt(m.z, 0)} m from the root` : (m ? '' : 'none found in the scanned range')}</td></tr>`; });
  $('#bk-region').innerHTML = rows.join(''); $('#bk-region-wrap').hidden = false;
}
function fillValidation() {
  const v = D.validation, fd = D.freq_dir || ['flap', 'edge', 'flap', 'edge'], pc = (a, b) => (a / b - 1) * 100;
  const sign = x => (x > 0 ? '+' : '−') + fmt(Math.abs(x), 1) + ' %';
  const names = { flap: 'flapwise', edge: 'edgewise' }, cnt = { flap: 0, edge: 0 };
  const rows = [['Blade mass', fmt(v.mass_fe / 1000, 1) + ' t', fmt(v.mass_ref / 1000, 1) + ' t', sign(pc(v.mass_fe, v.mass_ref))]];
  const refIdx = { flap: [0, 2], edge: [1, 3] };
  v.f_fe.forEach((f, i) => { const d = fd[i], k = cnt[d]++; const r = v.f_ref[refIdx[d][k]];
    if (r !== undefined) rows.push([`${k ? '2nd' : '1st'} ${names[d]} natural frequency`, fmt(f, 3) + ' Hz', fmt(r, 3) + ' Hz', sign(pc(f, r))]); });
  rows.push(['Tip sag under its own weight (flapwise, 1 g)', fmt(v.sag_fe, 2) + ' m', fmt(v.sag_ref, 2) + ' m', sign(pc(v.sag_fe, v.sag_ref))]);
  const c = D.cases.U12;
  rows.push(['Tip deflection, 12 m/s case, vs. beam with OpenFAST moments', fmt(c.tip.fe_dx, 1) + ' m', fmt(v.tipU12_beam, 1) + ' m', sign(pc(c.tip.fe_dx, v.tipU12_beam))]);
  rows.push(['Tip deflection, 12 m/s case, vs. OpenFAST (ElastoDyn)', fmt(c.tip.fe_dx, 1) + ' m', fmt(c.tip.of_dx, 1) + ' m', sign(pc(c.tip.fe_dx, c.tip.of_dx))]);
  rows.push(['Root bending moment, 12 m/s case', fmt(c.root_fe.My / 1e6, 1) + ' MN m', fmt(c.root_of.My / 1e6, 1) + ' MN m', sign(pc(c.root_fe.My, c.root_of.My))]);
  $('#val-table').innerHTML = rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join('')}</tr>`).join('');
}
function fillTables() {
  regionTable(); fillValidation();
  const tb = $('#bk-table');
  tb.innerHTML = Object.keys(CASES).map(k => { const c = D.cases[k];
    return `<tr><td>${CASES[k]}</td><td>${fmt(Math.hypot(c.root_of.Mx, c.root_of.My) / 1e6, 1)} MN m</td><td>${fmt(c.tip.fe_dx, 1)} m (${fmt(c.tip.of_dx, 1)} m)</td><td>+${fmt(c.peak_t.v * 100, 2)} / −${fmt(-c.peak_c.v * 100, 2)} %</td><td><b>${fmt(c.lam, 2)}</b></td><td>${region(c.mode_at.col)}, ${fmt(c.mode_at.z, 0)} m</td></tr>`; }).join('');
}

// ------------------------------------------------------------------ UI
function setView(v) {
  S.view = v;
  document.querySelectorAll('#view-seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  $('#case-group').toggleAttribute('hidden', v === 'layup');
  $('#deform-label').toggleAttribute('hidden', v !== 'strain');
  focus();
  updateShape(); updateColors(); request();
}
function focus() {
  const d = S.view === 'buckle' ? 20 : 110;
  if (S.view === 'buckle') {                       // centre on the mode: |amplitude|^2-weighted centroid
    const m = field(S.cas, 'mode'), n = base.length / 3, c = [0, 0, 0]; let w = 0;
    for (let i = 0; i < n; i++) { const q = m[i] * m[i]; w += q; for (let j = 0; j < 3; j++) c[j] += q * base[3 * i + j]; }
    controls.target.set(c[0] / w, c[1] / w, c[2] / w);
  } else controls.target.set(52, 0, 0); const dir = camera.position.clone().sub(controls.target).normalize();
  camera.position.copy(controls.target).addScaledVector(dir.lengthSq() > 0 ? dir : new THREE.Vector3(0, .37, .93), d); controls.update();
}
function setCase(c) {
  S.cas = c; document.querySelectorAll('#case-seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === c));
  if (S.view === 'buckle') focus(); updateShape(); updateColors(); caseNumbers(); drawStrain(); request();
}
function drawAll() { drawSection(); drawStrain(); }
async function main() {
  try {
    const [j, b] = await Promise.all([fetch(BASE + 'blade.json?v=1').then(r => r.json()), fetch(BASE + 'blade.bin?v=1').then(r => r.arrayBuffer())]);
    D = j; BIN = b;
  } catch (e) { $('[data-status]').textContent = 'Could not load the model results.'; return; }
  $('[data-status]').hidden = true;
  initViewer();
  document.querySelectorAll('#view-seg button').forEach(b => b.addEventListener('click', () => setView(b.dataset.v)));
  document.querySelectorAll('#case-seg button').forEach(b => b.addEventListener('click', () => setCase(b.dataset.c)));
  document.querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => {
    const [v, c] = b.dataset.show.split(':'); if (c) setCase(c); setView(v); $('#viewer').scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  $('#deform').addEventListener('change', e => { S.deform = e.target.checked; updateShape(); request(); });
  const sr = $('#sec-range'); sr.addEventListener('input', () => { S.sec = +sr.value; $('#sec-out').textContent = fmt(S.sec * 100, 0) + ' %'; updateRing(); drawSection(); request(); });
  const ex = $('#sec-exag'); ex.addEventListener('input', () => { $('#sec-exag-out').textContent = ex.value + '×'; drawSection(); });
  $('#sec-exag-out').textContent = ex.value + '×';
  sr.dispatchEvent(new Event('input'));
  fillTables(); setCase('U12'); setView('layup'); drawAll();
  new ResizeObserver(() => drawAll()).observe($('#sec-canvas'));
}
main();
