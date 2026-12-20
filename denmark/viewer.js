// Rotatable close-up of one turbine type (deck.gl OrbitView, metres, z up), with dimension labels,
// a person for scale and an optional second turbine for comparison.
import { towerMesh, transitionMesh, nacelleMesh, rotorMesh, personMesh, turbineMatrices, rotorRpm, ratedRpm, STYLES, modelOf,
  ROTOR_KINDS, TOWER_KINDS } from "./mesh.js";

const { Deck, OrbitView, SimpleMeshLayer, LineLayer, TextLayer, SolidPolygonLayer, COORDINATE_SYSTEM,
  LightingEffect, AmbientLight, DirectionalLight } = deck;

const MESH = { tp: transitionMesh(), person: personMesh(),
  ...Object.fromEntries(STYLES.map(s => [`nac:${s}`, nacelleMesh(s)])),
  ...Object.fromEntries(TOWER_KINDS.map(k => [`tower:${k}`, towerMesh(k)])),
  ...Object.fromEntries(ROTOR_KINDS.map(k => [`rotor:${k}`, rotorMesh({ kind: k })])) };
const WHITE = [232, 234, 236], TP = [226, 186, 40], DIM = [156, 156, 156], LABEL = [239, 239, 239];

export class TurbineViewer {
  constructor(el) {
    this.el = el;
    this.items = [];
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.deck = new Deck({
      parent: el, width: "100%", height: "100%",
      views: new OrbitView({ orbitAxis: "Z", fovy: 35 }),
      controller: { dragPan: false, scrollZoom: { smooth: true } },
      initialViewState: { target: [0, 0, 60], zoom: 0, rotationOrbit: -20, rotationX: 6 },
      effects: [new LightingEffect({
        ambient: new AmbientLight({ intensity: 1.2 }),
        sun: new DirectionalLight({ direction: [-1, 1.5, -2], intensity: 2.2 }),
        fill: new DirectionalLight({ direction: [1, -1, -0.5], intensity: 0.6 }),
      })],
      layers: [],
    });
    this.t0 = performance.now();
    const tick = () => { if (this.items.length) this.render(); this.raf = requestAnimationFrame(tick); };
    if (!this.reduced) this.raf = requestAnimationFrame(tick);
  }

  /** Camera that fits a scene `width` wide (incl. label margins) and `height` tall. */
  view(height, width, cx) {
    const { clientWidth: w, clientHeight: h } = this.el;
    const zoom = Math.log2(Math.min(h / (height * 1.3), w / (width * 1.12)));
    return { target: [cx, 0, height * 0.5], rotationOrbit: -20, rotationX: 6, zoom, minZoom: zoom - 2, maxZoom: 7 };
  }

  /** items: [{D, hub, style, offshore, label, wind (m/s or null), spec (see speedSpec)}] — first is the main one.
   *  Without live wind the rotor turns at an illustrative 8 m/s. */
  set(items) {
    let x = 0;
    this.items = items.map((it, k) => {
      if (k) x += items[k - 1].D / 2 + it.D / 2 + 30 + 0.35 * Math.max(items[k - 1].D, it.D);
      const spec = { offshore: it.offshore, ...(it.spec || {}) };
      const rpm = it.wind == null ? Math.max(rotorRpm(8, it.D, spec), 0.35 * ratedRpm(it.D, spec)) : rotorRpm(it.wind, it.D, spec);
      return { ...it, x, rpm, phase: k * 0.7 };
    });
    const height = Math.max(...this.items.map(it => it.hub + it.D / 2)) + 12;
    // labels: "hub …" left of the first turbine, "rotor Ø …" right of the last (≈ 0.45 of the height each)
    const left = this.items[0].D / 2 + 0.45 * height, right = this.items.at(-1).D / 2 + 0.45 * height;
    this.deck.setProps({ initialViewState: this.view(height, x + left + right, (x + right - left) / 2) });
    this.render();
  }

  render() {
    const t = (performance.now() - this.t0) / 1000;
    const parts = [];
    for (const it of this.items) {
      const spin = this.reduced ? 0 : it.phase + t * it.rpm / 60 * 2 * Math.PI;
      // side view: rotor faces the camera's left (wind from 300°) so the profile and rotor are both visible
      const m = turbineMatrices(it.D, it.hub, it.style, 300, spin);
      const tr = M => { const c = M.slice(); c[12] += it.x; return c; };
      const md = modelOf(it.style);
      parts.push({ mesh: `tower:${md.tower}`, m: tr(m.tower), color: WHITE });
      parts.push({ mesh: `nac:${it.style}`, m: tr(m.nacelle), color: WHITE });
      parts.push({ mesh: `rotor:${md.rotor}`, m: tr(m.rotor), color: WHITE });
      if (it.offshore) parts.push({ mesh: "tp", m: [3.2 + it.D * 0.03, 0, 0, 0, 0, 3.2 + it.D * 0.03, 0, 0, 0, 0, 18, 0, it.x, 0, -2, 1], color: TP });
      parts.push({ mesh: "person", m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, it.x + it.D * 0.04 + 4, -3, 0, 1], color: [231, 102, 36] });
    }
    const layers = [];
    const ground = { x0: -this.items[0].D * 0.7, x1: this.items.at(-1).x + this.items.at(-1).D * 0.7, y: this.items[0].D * 0.6 };
    layers.push(new SolidPolygonLayer({
      id: "ground", coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      data: [[[ground.x0, -ground.y, 0], [ground.x1, -ground.y, 0], [ground.x1, ground.y, 0], [ground.x0, ground.y, 0]]],
      getPolygon: d => d, getFillColor: [40, 43, 46], material: false,
    }));
    for (const name of new Set(parts.map(p => p.mesh))) {
      layers.push(new SimpleMeshLayer({
        id: `v-${name}`, coordinateSystem: COORDINATE_SYSTEM.CARTESIAN, mesh: MESH[name],
        data: parts.filter(p => p.mesh === name), getPosition: [0, 0, 0],
        getTransformMatrix: p => p.m, getColor: p => p.color,
        material: { ambient: 0.35, diffuse: 0.6, shininess: 24, specularColor: [60, 60, 60] },
        updateTriggers: { getTransformMatrix: t },
      }));
    }
    // dimension lines + labels (placed in the plane facing the default camera)
    const dims = [], labels = [];
    for (const it of this.items) {
      const xl = it.x - it.D / 2 - 8;
      dims.push({ a: [xl, 0, 0], b: [xl, 0, it.hub] }, { a: [xl - 3, 0, it.hub], b: [xl + 3, 0, it.hub] }, { a: [xl - 3, 0, 0], b: [xl + 3, 0, 0] });
      labels.push({ p: [xl - 2, 0, it.hub / 2], text: `hub ${fmt(it.hub)} m`, anchor: "end" });
      const xr = it.x + it.D / 2 + 6;
      dims.push({ a: [xr, 0, it.hub - it.D / 2], b: [xr, 0, it.hub + it.D / 2] }, { a: [xr - 3, 0, it.hub - it.D / 2], b: [xr + 3, 0, it.hub - it.D / 2] }, { a: [xr - 3, 0, it.hub + it.D / 2], b: [xr + 3, 0, it.hub + it.D / 2] });
      labels.push({ p: [xr + 2, 0, it.hub], text: `Ø ${fmt(it.D)} m`, anchor: "start" });
      labels.push({ p: [it.x, 0, it.hub + it.D / 2 + 6], text: `tip ${fmt(it.hub + it.D / 2)} m`, anchor: "middle" });
      if (it.label) labels.push({ p: [it.x, 0, -8], text: it.label, anchor: "middle", strong: true });
    }
    layers.push(new LineLayer({ id: "dims", coordinateSystem: COORDINATE_SYSTEM.CARTESIAN, data: dims,
      getSourcePosition: d => d.a, getTargetPosition: d => d.b, getColor: DIM, getWidth: 1 }));
    layers.push(new TextLayer({ id: "labels", coordinateSystem: COORDINATE_SYSTEM.CARTESIAN, data: labels,
      getPosition: d => d.p, getText: d => d.text, getColor: LABEL, getSize: d => d.strong ? 13 : 12,
      getTextAnchor: d => d.anchor, getAlignmentBaseline: "center", fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
      fontWeight: 500, characterSet: "auto", outlineWidth: 3, outlineColor: [25, 25, 25], fontSettings: { sdf: true } }));
    this.deck.setProps({ layers });
  }

  destroy() { cancelAnimationFrame(this.raf); this.deck.finalize(); }
}

const fmt = v => (Math.round(v * 10) / 10).toLocaleString("en");
