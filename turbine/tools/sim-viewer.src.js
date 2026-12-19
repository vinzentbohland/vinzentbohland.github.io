// Animated IEA-15-240-RWT driven by pre-computed OpenFAST runs.
// Source of turbine/sim/viewer.min.js; bundle with:
//   esbuild turbine/tools/sim-viewer.src.js --bundle --minify --format=esm --outfile=turbine/sim/viewer.min.js
// All geometry and kinematics use OpenFAST/ElastoDyn axes (x downwind, y to port, z up, origin at the tower axis
// on mean sea level); one root rotation maps them to three.js (y up).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { initAnalysis, drawAnalysis } from './sim-analysis.src.js';

const BASE = 'turbine/sim/';
const DEG = Math.PI / 180;
const root = document.getElementById('sim');
const canvas = root.querySelector('canvas.sim-canvas');
const ui = {
  status: root.querySelector('.sim-status'), play: document.getElementById('sim-play'), time: document.getElementById('sim-time'),
  clock: document.getElementById('sim-clock'), speed: document.getElementById('sim-speed'), scale: document.getElementById('sim-scale'),
  cases: document.querySelector('.sim-picker'), note: document.getElementById('sim-note'), readouts: document.getElementById('sim-readouts'), charts: document.getElementById('sim-charts'),
};

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.NeutralToneMapping;
const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xdfe9f3, 0x3a4652, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-300, 500, 250); scene.add(sun);
const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
camera.position.set(-250, 120, 250);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 95, 0); controls.enableDamping = true; controls.maxDistance = 1500; controls.minDistance = 20;
controls.update();
const world = new THREE.Group(); world.rotation.x = -Math.PI / 2; scene.add(world);   // ElastoDyn z-up -> three y-up

// ---------- helpers ----------
const poly = (c, h) => c.reduce((s, ck, i) => s + ck * h ** (i + 2), 0);       // ElastoDyn tower mode shape, coefficients for h^2..h^6
function interp1(xs, ys, x) {                                                     // linear, clamped below, extrapolated above
  if (x <= xs[0]) return ys[0] * Math.max(x, 0) / xs[0];
  let i = 1; while (i < xs.length - 1 && xs[i] < x) i++;
  const w = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + w * (ys[i] - ys[i - 1]);
}
function waveNumber(w, h) {                                                       // linear dispersion w^2 = g k tanh(k h)
  let k = w * w / 9.81; for (let i = 0; i < 30; i++) { const t = Math.tanh(k * h); k -= (k * t - w * w / 9.81) / (t + k * h * (1 - t * t)); }
  return k;
}

// ---------- state ----------
let parts = null, data = null, meta = null, idx = {}, t = 0, playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let speed = 1, scale = 1, caseId = null, wasEvent = false, blades = [], tower = null, sea = null, rig = {};

async function loadParts() {
  const gltf = await new GLTFLoader().loadAsync(BASE + 'iea-15-240-rwt-parts.glb?v=1');
  const get = n => { let m = null; gltf.scene.traverse(o => { if (o.isMesh && (o.name === n || o.parent?.name === n)) m = m || o; }); return m; };
  const mat = new THREE.MeshStandardMaterial({ color: 0xaab2bc, metalness: 0.1, roughness: 0.55 });
  const mk = n => { const m = get(n); m.material = mat; m.removeFromParent(); m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.set(1, 1, 1); return m; };
  parts = { blade: mk('blade'), hub: mk('hub'), nacelle: mk('nacelle'), tower: mk('tower'), monopile: mk('monopile') };
}

function buildRig() {
  // static substructure
  world.add(parts.monopile);
  // platform (transition piece, ElastoDyn platform reference point at z = 15 m)
  const P = new THREE.Group(); world.add(P);
  const tw = parts.tower; tw.position.z = -meta.tower_base; tw.geometry = tw.geometry.clone(); P.add(tw);
  const pos = tw.geometry.attributes.position, L = meta.tower_top - meta.tower_base, M = meta.tower_modes;
  const base = Float32Array.from(pos.array), sh = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    const h = Math.min(Math.max((base[3 * i + 2] - meta.tower_base) / L, 0), 1);
    sh.set([poly(M.TwFAM1Sh, h), poly(M.TwFAM2Sh, h), poly(M.TwSSM1Sh, h), poly(M.TwSSM2Sh, h)], 4 * i);
  }
  tower = { pos, base, sh };
  const TT = new THREE.Group(); P.add(TT);                       // yaw bearing (tower top)
  const Y = new THREE.Group(); TT.add(Y); Y.add(parts.nacelle);  // nacelle yaw
  const S = new THREE.Group(); Y.add(S);                         // shaft: hub centre, 6 deg tilt (downwind end down)
  S.position.set(-12.031, 0, 5.614); S.rotation.y = 6 * DEG;
  const A = new THREE.Group(); S.add(A); A.add(parts.hub);       // rotor azimuth about +x (clockwise seen from upwind)
  // blades: ElastoDyn blade k sits at azimuth + 120 deg (k-1); precone 4 deg upwind; root at hub radius 3.97 m
  blades = [0, 1, 2].map(k => {
    const az = new THREE.Group(); az.rotation.x = k * 2 * Math.PI / 3; A.add(az);
    const cone = new THREE.Group(); cone.rotation.y = -4 * DEG; az.add(cone);
    const pitch = new THREE.Group(); pitch.position.z = 3.97; cone.add(pitch);
    const m = parts.blade.clone(); m.geometry = parts.blade.geometry.clone(); pitch.add(m);
    const p = m.geometry.attributes.position;
    return { pitch, pos: p, base: Float32Array.from(p.array), w: new Float32Array(p.count * 6) };
  });
  // sea surface: unidirectional linear waves along +x, rebuilt from the simulated elevation at the monopile
  const g = new THREE.PlaneGeometry(1000, 1000, 400, 1);
  const sm = new THREE.MeshStandardMaterial({ color: 0x2d6e96, roughness: 0.25, metalness: 0, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false });
  sm.onBeforeCompile = sh => {                                   // fade the sea out radially so it has no hard edge
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>',
      '#include <dithering_fragment>\n  gl_FragColor.a *= 1.0 - smoothstep(0.2, 0.5, length(vSeaUv - 0.5));');
    sh.fragmentShader = 'varying vec2 vSeaUv;\n' + sh.fragmentShader;
    sh.vertexShader = 'varying vec2 vSeaUv;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSeaUv = uv;');
  };
  const seaMesh = new THREE.Mesh(g, sm); world.add(seaMesh);
  sea = { pos: g.attributes.position, nx: 401 };
  rig = { P, TT, Y, A };
}

// Blade deflection shapes. Every case has its own SVD basis (sign and mixing differ between runs), so the
// per-vertex weights must be rebuilt whenever a case is loaded, never kept from the first one.
function setBladeBasis() {
  const r = meta.blade_r, nb = r.length, Bx = meta.blade_basis.map(v => v.slice(0, nb)), By = meta.blade_basis.map(v => v.slice(nb));
  for (const { base: b0, w } of blades) for (let i = 0, n = b0.length / 3; i < n; i++) for (let j = 0; j < 3; j++) {
    w[6 * i + j] = interp1(r, Bx[j], b0[3 * i + 2]);
    w[6 * i + 3 + j] = interp1(r, By[j], b0[3 * i + 2]);
  }
}

function setWaves() {
  const W = meta.waves; sea.comp = W.f.map((f, i) => { const w = 2 * Math.PI * f; return [w, waveNumber(w, W.depth), W.a[i], W.phi[i]]; });
  sea.x = Array.from({ length: sea.nx }, (_, i) => sea.pos.getX(i));
}

async function loadCase(id) {
  caseId = id; ui.status.textContent = 'Loading simulation…'; ui.status.hidden = false;
  const [m, buf] = await Promise.all([fetch(`${BASE}${id}.json?v=3`).then(r => r.json()), fetch(`${BASE}${id}.bin?v=3`).then(r => r.arrayBuffer())]);
  if (id !== caseId) return;
  meta = m; data = new Int16Array(buf); idx = Object.fromEntries(meta.channels.map((c, i) => [c, i]));
  if (!blades.length) buildRig();
  const event = id.startsWith('E_'), btn = ui.cases.querySelector(`button[data-case="${id}"]`);
  setBladeBasis(); setWaves(); ui.time.max = (meta.n - 1) * meta.dt; t = event || wasEvent ? 0 : Math.min(t, +ui.time.max); wasEvent = event;
  for (const b of document.querySelectorAll('button[data-case]')) b.setAttribute('aria-pressed', String(b.dataset.case === id));
  ui.note.textContent = btn?.dataset.note || ''; ui.note.hidden = !btn?.dataset.note;
  buildCharts(); drawAnalysis(); ui.status.hidden = true;
}

// value of channel c at time t (linear interpolation between 10 Hz samples; azimuth unwrapped)
function val(c, tt = t) {
  const nc = meta.channels.length, i = idx[c], f = Math.min(Math.max(tt / meta.dt, 0), meta.n - 1.001), k = Math.floor(f), w = f - k;
  const q = j => (data[j * nc + i] + 32768) / 65535 * meta.span[i] + meta.lo[i];
  let a = q(k), b = q(k + 1);
  if (c === 'azimuth' && b - a < -180) b += 360;
  return a + w * (b - a);
}

function pose() {
  const s = scale;
  rig.P.position.set(s * val('surge'), s * val('sway'), meta.tower_base + s * val('heave'));
  rig.P.rotation.set(s * val('roll') * DEG, s * val('ptch') * DEG, s * val('pyaw') * DEG);
  const L = meta.tower_top - meta.tower_base;
  rig.TT.position.set(s * val('ttDx'), s * val('ttDy'), L + s * val('ttDz'));
  rig.TT.rotation.set(s * val('ttRx') * DEG, s * val('ttRy') * DEG, s * val('ttRz') * DEG);
  rig.Y.rotation.z = val('yaw') * DEG;
  rig.A.rotation.x = val('azimuth') * DEG;
  // tower bending from the four ElastoDyn tower modes
  const q = ['qFA1', 'qFA2', 'qSS1', 'qSS2'].map(c => s * val(c)), { pos, base, sh } = tower, a = pos.array;
  for (let i = 0, n = pos.count; i < n; i++) {
    a[3 * i] = base[3 * i] + q[0] * sh[4 * i] + q[1] * sh[4 * i + 1];
    a[3 * i + 1] = base[3 * i + 1] + q[2] * sh[4 * i + 2] + q[3] * sh[4 * i + 3];
  }
  pos.needsUpdate = true;
  // blades: pitch about -zb (positive pitch turns the leading edge upwind), deflection from the 3-mode basis in frame b
  blades.forEach((b, k) => {
    b.pitch.rotation.z = -val(`pitch${k + 1}`) * DEG;
    const c = [1, 2, 3].map(j => s * val(`b${k + 1}m${j}`)), a = b.pos.array, w = b.w, b0 = b.base;
    for (let i = 0, n = b.pos.count; i < n; i++) {
      a[3 * i] = b0[3 * i] + c[0] * w[6 * i] + c[1] * w[6 * i + 1] + c[2] * w[6 * i + 2];
      a[3 * i + 1] = b0[3 * i + 1] + c[0] * w[6 * i + 3] + c[1] * w[6 * i + 4] + c[2] * w[6 * i + 5];
    }
    b.pos.needsUpdate = true;
  });
  // waves
  const eta = sea.x.map(x => sea.comp.reduce((e, [w, kk, amp, ph]) => e + amp * Math.cos(w * t - kk * x + ph), 0));
  const p = sea.pos; for (let i = 0; i < p.count; i++) p.setZ(i, eta[i % sea.nx]);
  p.needsUpdate = true;
}

// ---------- readouts & charts ----------
const SERIES = [
  ['wind', 'Hub-height wind speed', 'm/s', 1],
  ['rotSpeed', 'Rotor speed', 'rpm', 2],
  ['pitch1', 'Blade pitch', '°', 1],
  ['power', 'Generator power', 'MW', 2],
  ['thrust', 'Rotor thrust', 'MN', 2],
  ['tipDx1', 'Blade 1 tip deflection, flapwise', 'm', 2],
  ['ttDx', 'Tower-top displacement, fore-aft', 'm', 2],
  ['wave', 'Wave elevation at the monopile', 'm', 2],
];
// per-case swaps: the gust case turns the wind, which matters more than its small waves
const SWAP = { E_ECD: { wave: ['windDir', 'Wind direction relative to the rotor axis', '°', 1] } };
let charts = [];
function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function buildCharts() {
  ui.charts.textContent = ''; charts = [];
  for (const [c, label, unit, dp] of SERIES.map(s => SWAP[caseId]?.[s[0]] || s)) {
    const fig = document.createElement('figure'); fig.className = 'sim-chart';
    const cap = document.createElement('figcaption');
    const name = document.createElement('span'); name.textContent = label;
    const now = document.createElement('b');
    cap.append(name, now);
    const cv = document.createElement('canvas'); cv.setAttribute('role', 'img');
    const st = meta.stats[c]; cv.setAttribute('aria-label', `${label} over the ${Math.round(meta.n * meta.dt)} s run: mean ${st.mean.toFixed(dp)} ${unit}, min ${st.min.toFixed(dp)}, max ${st.max.toFixed(dp)}`);
    fig.append(cap, cv); ui.charts.append(fig);
    const seek = e => { const r = cv.getBoundingClientRect(); t = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * +ui.time.max; };
    cv.addEventListener('pointerdown', e => { seek(e); cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', e => { if (e.buttons) seek(e); });
    charts.push({ c, unit, dp, cv, now, img: null });
  }
  drawCharts(true);
}
function drawCharts(full) {
  const accent = css('--accent'), muted = css('--muted'), line = css('--line');
  for (const ch of charts) {
    const { cv } = ch, dpr = Math.min(devicePixelRatio, 2), W = cv.clientWidth, H = cv.clientHeight;
    if (full || cv.width !== Math.round(W * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      const off = document.createElement('canvas'); off.width = cv.width; off.height = cv.height;
      const g = off.getContext('2d'); g.scale(dpr, dpr);
      const st = meta.stats[ch.c], pad = (st.max - st.min) * 0.08 || 1, lo = st.min - pad, hi = st.max + pad;
      const y = v => H - 14 - (v - lo) / (hi - lo) * (H - 22);
      g.strokeStyle = line; g.lineWidth = 1; g.beginPath(); g.moveTo(0, H - 14.5); g.lineTo(W, H - 14.5); g.stroke();
      g.fillStyle = muted; g.font = '11px system-ui, sans-serif'; g.textBaseline = 'top';
      g.fillText(`${st.min.toFixed(ch.dp)}–${st.max.toFixed(ch.dp)} ${ch.unit}`, 0, H - 12);
      const T = +ui.time.max; g.textAlign = 'right'; g.fillText(`${Math.round(T)} s`, W, H - 12);
      g.strokeStyle = accent; g.lineWidth = 1.5; g.lineJoin = 'round'; g.beginPath();
      for (let px = 0; px <= W; px++) { const v = val(ch.c, px / W * T); px ? g.lineTo(px, y(v)) : g.moveTo(px, y(v)); }
      g.stroke(); ch.img = off;
    }
    const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(ch.img, 0, 0);
    g.scale(dpr, dpr); const x = t / +ui.time.max * W;
    g.strokeStyle = css('--ink'); g.lineWidth = 1; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H - 14); g.stroke();
    ch.now.textContent = `${val(ch.c).toFixed(ch.dp)} ${ch.unit}`;
  }
}

// ---------- loop & controls ----------
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
}
let last = performance.now(), lastChart = 0;
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1); last = now;
  if (meta && blades.length) {
    if (playing) { t += dt * speed; if (t > +ui.time.max) t = 0; }
    pose(); ui.time.value = t; ui.clock.textContent = `${t.toFixed(1)} s`;
    if (now - lastChart > 100) { drawCharts(false); drawAnalysis(); lastChart = now; }
  }
  resize(); controls.update(); renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
function setPlaying(p) { playing = p; ui.play.textContent = p ? 'Pause' : 'Play'; ui.play.setAttribute('aria-pressed', String(p)); }
ui.play.addEventListener('click', () => setPlaying(!playing));
ui.time.addEventListener('input', () => { t = +ui.time.value; });
ui.speed.addEventListener('change', () => { speed = +ui.speed.value; });
ui.scale.addEventListener('change', () => { scale = +ui.scale.value; });
document.addEventListener('click', e => {                     // picker buttons, and "replay" buttons further down the page
  const b = e.target.closest('button[data-case]'); if (!b) return;
  loadCase(b.dataset.case); if (!ui.cases.contains(b)) root.scrollIntoView({ behavior: 'smooth' }); if (!playing) setPlaying(true);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (meta) { drawCharts(true); drawAnalysis(); } });
addEventListener('resize', () => { if (meta) { drawCharts(true); drawAnalysis(); } });
initAnalysis(BASE, () => ({ caseId, t, val, ready: !!meta && idx.windRot !== undefined && caseId.startsWith('U') })).then(() => meta && drawAnalysis());

setPlaying(playing);
loadParts().then(() => loadCase(ui.cases.querySelector('button[aria-pressed="true"]')?.dataset.case || ui.cases.querySelector('button').dataset.case))
  .catch(err => { ui.status.textContent = 'The simulation could not be loaded.'; console.error(err); });
requestAnimationFrame(frame);
window.turbineSim = { camera, controls, scene, setTime: v => { t = v; } };   // for debugging from the console
