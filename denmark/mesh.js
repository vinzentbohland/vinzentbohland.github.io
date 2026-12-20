// Procedural, stylised 3D turbine parts as triangle meshes for deck.gl SimpleMeshLayer.
//
// Frame (metres): x = east, y = north, z = up. Every part is a *unit* shape that is stretched per
// turbine with a model matrix (see turbineMatrices), so one mesh serves the whole fleet:
//   tower    tapered tube, base diameter 1, height 1
//   nacelle  one per style, length/width/height 1, rotor end towards +y, tower axis at y = 0
//   rotor    3 blades + spinner for diameter 1, rotor axis along +y, hub centre at the origin
// The shapes are generic families (classic Vestas, Bonus, NEG Micon, direct drive, Enercon-like egg)
// built from the register's dimensions, not replicas of any manufacturer's CAD. The older Danish families
// (V15/V17, V25-V47, Bonus, Nordtank, Micon) and the 1978 Tvind turbine were shaped after photographs
// (Wikimedia Commons), including their paint: per-vertex colours (COLOR_0) multiply the layer colour.

class Builder {
  constructor() { this.p = []; this.n = []; this.c = []; this.i = []; this.col = WHITE3; this.paint = null; }
  vert(p, n, col = this.col) { this.p.push(...p); this.n.push(...n); this.c.push(...col); return this.p.length / 3 - 1; }
  /** Flat-shaded triangle; its normal is oriented away from the point `inside` (winding-independent). */
  tri(a, b, c, inside) {
    const cr = cross(sub(b, a), sub(c, a));
    if (Math.hypot(...cr) < 1e-12) return;              // degenerate (e.g. a split point on a section edge)
    let n = norm(cr);
    if (inside) {
      const m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      if (dot(n, sub(m, inside)) < 0) { n = [-n[0], -n[1], -n[2]]; [b, c] = [c, b]; }
    }
    const k = this.p.length / 3;
    const col = this.paint ? this.paint([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]) : this.col;
    for (const q of [a, b, c]) this.vert(q, n, col);
    this.i.push(k, k + 1, k + 2);
  }
  quad(a, b, c, d, inside) { this.tri(a, b, c, inside); this.tri(a, c, d, inside); }
  /** Smooth surface of revolution: rings of [z, r] around the axis `axis` ('z' or 'y'). */
  lathe(profile, seg = 24, axis = "z", centre = [0, 0, 0], scale = [1, 1]) {
    if (this.paint) return this.latheFaceted(profile, seg, axis, centre, scale);
    const base = this.p.length / 3;
    for (let k = 0; k < profile.length; k++) {
      const [h, r] = profile[k];
      // profile slope for normals
      const [h0, r0] = profile[Math.max(k - 1, 0)], [h1, r1] = profile[Math.min(k + 1, profile.length - 1)];
      const dh = h1 - h0, dr = r1 - r0, L = Math.hypot(dh, dr) || 1;
      for (let s = 0; s <= seg; s++) {
        const a = (s / seg) * 2 * Math.PI, c = Math.cos(a), si = Math.sin(a);
        const nr = dh / L, nh = -dr / L;          // outward normal in (radial, axial)
        if (axis === "z") this.vert([centre[0] + r * c * scale[0], centre[1] + r * si * scale[1], centre[2] + h], [nr * c, nr * si, nh]);
        else this.vert([centre[0] + r * c * scale[0], centre[1] + h, centre[2] + r * si * scale[1]], [nr * c, nh, nr * si]);
      }
    }
    const W = seg + 1;
    for (let k = 0; k < profile.length - 1; k++)
      for (let s = 0; s < seg; s++) {
        const a = base + k * W + s, b = a + 1, c = a + W, d = c + 1;
        if (axis === "z") this.i.push(a, b, d, a, d, c); else this.i.push(a, d, b, a, c, d);
      }
  }
  /** Lathe with separate vertices per quad so each quad can take its own paint colour (crisp stripes);
   *  normals are smooth around the axis and constant along each profile segment (sharp steps). */
  latheFaceted(profile, seg, axis, centre, scale) {
    const P = (h, r, a) => axis === "z"
      ? [centre[0] + r * Math.cos(a) * scale[0], centre[1] + r * Math.sin(a) * scale[1], centre[2] + h]
      : [centre[0] + r * Math.cos(a) * scale[0], centre[1] + h, centre[2] + r * Math.sin(a) * scale[1]];
    for (let k = 0; k < profile.length - 1; k++) {
      const [h0, r0] = profile[k], [h1, r1] = profile[k + 1];
      const L = Math.hypot(h1 - h0, r1 - r0);
      if (L < 1e-12) continue;
      const nr = (h1 - h0) / L, nh = -(r1 - r0) / L;
      for (let s = 0; s < seg; s++) {
        const a0 = (s / seg) * 2 * Math.PI, a1 = ((s + 1) / seg) * 2 * Math.PI;
        const N = a => axis === "z" ? [nr * Math.cos(a), nr * Math.sin(a), nh] : [nr * Math.cos(a), nh, nr * Math.sin(a)];
        const q = [P(h0, r0, a0), P(h0, r0, a1), P(h1, r1, a0), P(h1, r1, a1)];
        const mid = P((h0 + h1) / 2, (r0 + r1) / 2, (a0 + a1) / 2);
        const col = this.paint(mid);
        const base = this.p.length / 3;
        this.vert(q[0], N(a0), col); this.vert(q[1], N(a1), col); this.vert(q[2], N(a0), col); this.vert(q[3], N(a1), col);
        if (axis === "z") this.i.push(base, base + 1, base + 3, base, base + 3, base + 2);
        else this.i.push(base, base + 3, base + 1, base, base + 2, base + 3);
      }
    }
  }
  /** Convex prism from a closed outline in the x-z plane, extruded along y from y0 to y1 (flat shaded). */
  prism(outline, y0, y1) {
    const m = outline.length;
    const c = [outline.reduce((s, q) => s + q[0], 0) / m, (y0 + y1) / 2, outline.reduce((s, q) => s + q[1], 0) / m];
    for (let k = 0; k < m; k++) {
      const [x0, z0] = outline[k], [x1, z1] = outline[(k + 1) % m];
      this.quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], c);
    }
    for (let k = 1; k < m - 1; k++) {
      this.tri([outline[0][0], y1, outline[0][1]], [outline[k][0], y1, outline[k][1]], [outline[k + 1][0], y1, outline[k + 1][1]], c);
      this.tri([outline[0][0], y0, outline[0][1]], [outline[k + 1][0], y0, outline[k + 1][1]], [outline[k][0], y0, outline[k][1]], c);
    }
  }
  /** Loft between two outlines (same vertex count) given as 3D points: flat shaded side faces. */
  loft(a, b) {
    const all = [...a, ...b], c = [0, 1, 2].map(j => all.reduce((s, q) => s + q[j], 0) / all.length);
    for (let k = 0; k < a.length; k++) {
      const k1 = (k + 1) % a.length;
      this.quad(a[k], a[k1], b[k1], b[k], c);
    }
  }
  mesh() {
    return {
      attributes: {
        POSITION: { value: new Float32Array(this.p), size: 3 },
        NORMAL: { value: new Float32Array(this.n), size: 3 },
        COLOR_0: { value: new Float32Array(this.c), size: 3 },
      },
      indices: { value: new Uint32Array(this.i), size: 1 },
    };
  }
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// paint (multiplied with the layer colour, so a dimmed / selected turbine keeps its pattern)
const WHITE3 = [1, 1, 1], RED = [0.80, 0.13, 0.15], BLUE = [0.16, 0.30, 0.62], GREY = [0.86, 0.87, 0.88],
  CONCRETE = [0.93, 0.93, 0.91], GRASS = [0.42, 0.52, 0.30], DARK = [0.35, 0.36, 0.38];

// ---------------------------------------------------------------- towers
// Tvind (1978): concrete tower in three stepped sections, painted in a red/white checkerboard, standing on
// the grass-covered conical foundation that holds the visitor room. Proportions measured on photographs:
// base ≈ 0.136 × tower height (≈ 7 m), steps at 40 % and 66 % of the height, mound ≈ 44 m across, ≈ 6 m high.
export const TVIND = { base: 7, towerH: 52, mound: { r: 22, h: 6 }, nacelle: { L: 20, W: 5.6, H: 5.6 } };

/** kind "tube": tapered steel tube (base diameter 1, height 1); "tvind": the Tvind concrete tower and its
 *  mound in the same units (x, y in base diameters, z in tower heights). */
export function towerMesh(kind = "tube") {
  const b = new Builder();
  if (kind === "tvind") {
    const { base, towerH, mound } = TVIND;
    const m = mound.h / towerH, R = mound.r / base;       // mound top / radius in tower units
    const body = z => m + z * (1 - m);                     // body fraction -> tower units
    const steps = [[0, 0.5], [0.4, 0.49], [0.4, 0.43], [0.66, 0.42], [0.66, 0.31], [1, 0.26]];
    const bands = 13, z0 = 0.09;                           // unpainted concrete foot, then 13 checker bands
    const zs = [...new Set([...steps.map(q => q[0]), ...Array.from({ length: bands + 1 }, (_, k) => z0 + k * (1 - z0) / bands)])]
      .sort((a, c) => a - c);
    const rAt = z => { for (let k = 0; k < steps.length - 1; k++) { const [za, ra] = steps[k], [zb, rb] = steps[k + 1];
      if (z >= za && z <= zb && zb > za) return ra + (rb - ra) * (z - za) / (zb - za); } return steps.at(-1)[1]; };
    const prof = [];
    for (const z of zs) {
      const atStep = steps.filter(q => q[0] === z);
      if (atStep.length === 2) prof.push([body(z), atStep[0][1]], [body(z), atStep[1][1]]);
      else prof.push([body(z), rAt(z)]);
    }
    prof.push([1, 0]);
    b.paint = p => {
      const z = (p[2] - m) / (1 - m);
      if (z < z0 || z > 0.999) return CONCRETE;
      const band = Math.floor((z - z0) / ((1 - z0) / bands)), sector = Math.floor(((Math.atan2(p[1], p[0]) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2));
      return (band + sector) % 2 ? RED : CONCRETE;
    };
    b.lathe(prof, 24, "z");
    b.paint = () => GRASS;
    b.lathe([[0, R], [m * 0.3, R * 0.78], [m * 0.7, R * 0.45], [m, 0.75], [m, 0.5]], 32, "z");
    b.paint = null;
    return b.mesh();
  }
  // base diameter 1 -> top 0.62 (a typical tubular steel tower taper), closed top
  b.lathe([[0, 0.5], [0.4, 0.43], [1, 0.31], [1, 0]], 20, "z");
  return b.mesh();
}

/** Offshore transition piece (unit: diameter 1, height 1), drawn yellow at the tower foot. */
export function transitionMesh() {
  const b = new Builder();
  b.lathe([[0, 0.5], [0.9, 0.5], [0.9, 0.75], [1, 0.75], [1, 0.5]], 20, "z");
  return b.mesh();
}

// ---------------------------------------------------------------- nacelles (unit box: x ∈ [-.5,.5], y ∈ [-.85,.15], z ∈ [-.5,.5])
const Y0 = -0.85, Y1 = 0.15;

const NACELLES = {
  // Vestas V15 / V17 (1980s): long housing, tall at the rotor and tapering to the rear, blue band
  "vestas-early": b => {
    const zs = [-0.34, -0.14];
    b.paint = c => Math.abs(c[0]) > 0.28 && c[2] > zs[0] && c[2] < zs[1] ? BLUE : WHITE3;
    const s = [box(Y1, 0.4, -0.42, 0.32, zs), box(Y1 - 0.12, 0.5, -0.5, 0.5, zs), box(Y0 + 0.05, 0.36, -0.5, 0.1, zs), box(Y0, 0.3, -0.46, 0.02, zs)];
    for (let k = 0; k < s.length - 1; k++) b.loft(s[k], s[k + 1]);
    cap(b, s[0], true); cap(b, s.at(-1), false);
    b.paint = null;
  },
  // Vestas V25-V47 (late 1980s-1990s): short box, sloping hood in front, blue band along the side
  "vestas-classic": b => {
    const zs = [-0.28, -0.08];
    b.paint = c => Math.abs(c[0]) > 0.38 && c[2] > zs[0] && c[2] < zs[1] ? BLUE : WHITE3;
    const s = [box(Y1, 0.42, -0.42, 0.22, zs), box(Y1 - 0.25, 0.5, -0.45, 0.42, zs), box(Y0 + 0.1, 0.5, -0.45, 0.5, zs), box(Y0, 0.42, -0.4, 0.45, zs)];
    for (let k = 0; k < s.length - 1; k++) b.loft(s[k], s[k + 1]);
    cap(b, s[0], true); cap(b, s.at(-1), false);
    b.paint = null;
  },
  // Long, smooth box with rounded edges and cooler on top at the rear
  "vestas-modern": b => {
    const s = [[Y1, 0.38, -0.38, 0.32], [Y1 - 0.12, 0.48, -0.48, 0.46], [Y0 + 0.08, 0.5, -0.5, 0.5], [Y0, 0.44, -0.44, 0.44]];
    for (let k = 0; k < s.length - 1; k++) b.loft(round(...s[k]), round(...s[k + 1]));
    cap(b, round(...s[0]), true); cap(b, round(...s[s.length - 1]), false);
    b.prism([[-0.32, 0.5], [0.32, 0.5], [0.3, 0.72], [-0.3, 0.72]], Y0 + 0.05, Y0 + 0.3);   // cooler
  },
  // Bonus (150 kW - 1 MW): horizontal cylinder with a rounded rear, the spinner closing the front
  bonus: b => {
    b.lathe([[-1, 0], [-0.97, 0.3], [-0.92, 0.45], [-0.85, 0.5], [-0.12, 0.5], [-0.05, 0.47], [0, 0.4], [0, 0]], 20, "y", [0, Y1, 0]);
  },
  // Nordtank (NTK 150-550): rounded "bullet" with a domed rear, slightly wider than high
  nordtank: b => {
    b.lathe([[-1, 0], [-0.98, 0.22], [-0.93, 0.36], [-0.84, 0.46], [-0.7, 0.5], [-0.25, 0.5], [-0.08, 0.46], [0, 0.38], [0, 0]],
      20, "y", [0, Y1, 0], [1, 0.88]);
  },
  // Siemens geared (SWT-2.3/3.6): long box, front tapering into the spinner
  siemens: b => {
    b.loft(round(Y1, 0.34, -0.36, 0.3), round(Y1 - 0.15, 0.5, -0.48, 0.48));
    b.loft(round(Y1 - 0.15, 0.5, -0.48, 0.48), round(Y0, 0.5, -0.48, 0.5));
    cap(b, round(Y1, 0.34, -0.36, 0.3), true); cap(b, round(Y0, 0.5, -0.48, 0.5), false);
  },
  // Micon / NEG Micon: angular grey box, full depth over the tower, the rear overhang cut away underneath,
  // red logo square on both sides near the front
  micon: b => {
    const zs = [0.1, 0.4];
    b.col = GREY;
    b.paint = c => Math.abs(c[0]) > 0.45 && c[1] < 0.07 && c[1] > -0.15 && c[2] > zs[0] && c[2] < zs[1] ? RED : GREY;
    const s = [box(Y1, 0.44, -0.42, 0.44, zs), box(0.07, 0.5, -0.5, 0.5, zs), box(-0.15, 0.5, -0.5, 0.5, zs), box(-0.3, 0.5, -0.5, 0.5, zs),
      box(-0.5, 0.5, -0.02, 0.5, zs), box(Y0, 0.5, 0.02, 0.45, zs)];
    for (let k = 0; k < s.length - 1; k++) b.loft(s[k], s[k + 1]);
    cap(b, s[0], true); cap(b, s.at(-1), false);
    b.paint = null; b.col = WHITE3;
  },
  // Direct drive: big generator ring right behind the hub, short housing behind it
  "direct-drive": b => {
    b.lathe([[0, 0.3], [0.03, 0.5], [0.32, 0.5], [0.36, 0.36]], 24, "y", [0, Y1 - 0.36, 0]);
    b.loft(round(Y1 - 0.36, 0.36, -0.42, 0.4), round(Y0, 0.36, -0.4, 0.42));
    cap(b, round(Y0, 0.36, -0.4, 0.42), false);
  },
  // Egg-shaped housing (as used by Enercon's ring-generator machines)
  egg: b => {
    const prof = [];
    for (let k = 0; k <= 14; k++) {
      const a = (k / 14) * Math.PI;
      prof.push([-Math.cos(a) * 0.5, Math.sin(a) * 0.5 * (1 - 0.25 * (k / 14))]);
    }
    b.lathe(prof, 24, "y", [0, -0.35, 0]);
  },
  // Tvind: long spindle, widest near the tower, painted in red/white stripes running nose to tail. Downwind
  // machine: the rotor sits at -y (behind the tower), the nose points into the wind (+y). Tower axis at y = 0.
  tvind: b => {
    b.paint = p => Math.floor(((Math.atan2(p[2], p[0]) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 8)) % 2 ? RED : WHITE3;
    b.lathe([[-0.5, 0], [-0.5, 0.1], [-0.46, 0.16], [-0.36, 0.34], [-0.2, 0.47], [-0.02, 0.5], [0.15, 0.46], [0.3, 0.34],
      [0.42, 0.18], [0.49, 0.07], [0.5, 0]], 32, "y");
    b.paint = null;
  },
  generic: b => {
    b.loft(rect(Y1, 0.45, -0.45, 0.4), rect(Y0, 0.5, -0.5, 0.5));
    cap(b, rect(Y1, 0.45, -0.45, 0.4), true); cap(b, rect(Y0, 0.5, -0.5, 0.5), false);
  },
};
export const STYLES = Object.keys(NACELLES);

/** Rectangle section at y: half-width w, bottom zb, top zt (counter-clockwise seen from +y). */
function rect(y, w, zb, zt) { return [[-w, y, zb], [w, y, zb], [w, y, zt], [-w, y, zt]]; }
/** Rectangle section with extra points on both sides at heights zs (so side bands can be painted). */
function box(y, w, zb, zt, zs = []) {
  const z = zs.map(v => Math.min(Math.max(v, zb), zt));
  return [[-w, y, zb], [w, y, zb], ...z.map(v => [w, y, v]), [w, y, zt], [-w, y, zt], ...z.slice().reverse().map(v => [-w, y, v])];
}
/** Rounded-rectangle section (8 points). */
function round(y, w, zb, zt) {
  const c = Math.min(w, (zt - zb) / 2) * 0.35;
  return [[-w + c, y, zb], [w - c, y, zb], [w, y, zb + c], [w, y, zt - c], [w - c, y, zt], [-w + c, y, zt], [-w, y, zt - c], [-w, y, zb + c]];
}
function cap(b, ring, front) {
  const c = [0, 1, 2].map(j => ring.reduce((s, q) => s + q[j], 0) / ring.length);
  const inside = [c[0], c[1] + (front ? -1 : 1), c[2]];   // caps face +y (front) or -y (rear)
  for (let k = 1; k < ring.length - 1; k++) b.tri(ring[0], ring[k], ring[k + 1], inside);
}

export function nacelleMesh(style) {
  const b = new Builder();
  (NACELLES[style] || NACELLES.generic)(b);
  return b.mesh();
}

/** Nacelle size in metres from rotor diameter (fitted by eye to published drawings and photos; stylised). */
export function nacelleSize(D, style) {
  if (style === "tvind") return { ...TVIND.nacelle };
  const dd = style === "direct-drive" || style === "egg";
  if (style === "vestas-early") return { L: 3.5 + 0.16 * D, W: 1.3 + 0.03 * D, H: 1.6 + 0.03 * D };
  return {
    L: dd ? 3 + 0.075 * D : 2.8 + 0.105 * D,
    W: 1.5 + 0.03 * D,
    H: 1.8 + 0.028 * D,
  };
}

/** Which tower, rotor and layout a nacelle style uses. */
const MODEL = {
  "vestas-early": { rotor: "early" },
  "vestas-classic": { rotor: "small" },
  micon: { rotor: "big" },
  nordtank: { rotor: "cone" },
  tvind: { rotor: "tvind", tower: "tvind", downwind: true },
};
export const modelOf = style => ({ rotor: "std", tower: "tube", downwind: false, ...(MODEL[style] || {}) });
export const ROTOR_KINDS = ["std", "small", "big", "cone", "early", "tvind"];
export const TOWER_KINDS = ["tube", "tvind"];

// ---------------------------------------------------------------- rotor (diameter 1)
// Spinner profiles [axial, radius] in rotor diameters, per family (from photographs)
const SPINNERS = {
  std: [[-0.02, 0.0], [-0.02, 0.042], [0.03, 0.04], [0.065, 0.025], [0.085, 0.0]],
  small: [[-0.02, 0], [-0.02, 0.034], [0.02, 0.034], [0.045, 0.02], [0.055, 0]],          // Vestas V25-V47
  big: [[-0.03, 0], [-0.03, 0.058], [0.025, 0.058], [0.07, 0.042], [0.095, 0]],           // Micon: big blunt nose
  cone: [[-0.02, 0], [-0.02, 0.048], [0.02, 0.046], [0.11, 0]],                            // Nordtank: pointed cone
  early: [[-0.03, 0], [-0.03, 0.07], [0.03, 0.07], [0.075, 0.05], [0.1, 0]],              // V15/V17: large spinner
  tvind: [[-0.02, 0], [-0.02, 0.03], [0.02, 0.03], [0.05, 0]],
};

/** kind: spinner family; "tvind" also paints the blades (red tips and a red band near the root). */
export function rotorMesh({ blades = 3, kind = "std" } = {}) {
  const b = new Builder();
  const R = 0.5, root = 0.035;
  // spinner (nose cone) pointing +y
  b.lathe(SPINNERS[kind] || SPINNERS.std, 20, "y");
  if (kind === "tvind") b.paint = c => { const r = Math.hypot(c[0], c[2]) / R; return r > 0.72 || (r > 0.2 && r < 0.45) ? RED : WHITE3; };
  // one blade along +z, chord along x, thickness along y; aerofoil-ish lens section with twist
  const N = 14, ring = 10;
  const secs = [];
  for (let k = 0; k <= N; k++) {
    const s = k / N, r = root + s * (R - root);
    const chord = s < 0.18 ? 0.028 + (0.07 - 0.028) * (s / 0.18) : 0.07 * (1 - 0.8 * ((s - 0.18) / 0.82) ** 0.9);
    const thick = chord * (s < 0.12 ? 0.9 - 4 * s : 0.2 - 0.08 * s);
    const twist = (14 * (1 - s) ** 1.5) * Math.PI / 180;
    const pts = [];
    for (let j = 0; j < ring; j++) {
      const a = (j / ring) * 2 * Math.PI;
      const x = 0.5 * chord * Math.cos(a) - 0.12 * chord, y = 0.5 * thick * Math.sin(a) * (Math.cos(a) > 0 ? 0.8 : 1.1);
      // mirrored in x so the leading edge faces the direction of rotation (clockwise seen from upwind)
      pts.push([-(x * Math.cos(twist) - y * Math.sin(twist)), x * Math.sin(twist) + y * Math.cos(twist) + 0.02, r]);
    }
    secs.push(pts);
  }
  for (let q = 0; q < blades; q++) {
    const a = (q / blades) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    const rot = p => [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];   // about +y
    const S = secs.map(sec => sec.map(rot));
    for (let k = 0; k < N; k++) b.loft(S[k], S[k + 1]);
    const tip = S[N], inTip = rot([0, 0.02, R - 0.05]);
    for (let j = 1; j < ring - 1; j++) b.tri(tip[0], tip[j], tip[j + 1], inTip);
  }
  return b.mesh();
}

// ---------------------------------------------------------------- per-turbine placement
/** Tower base diameter in metres (stylised: grows with rotor size; Tvind measured from photos). */
export const towerBase = (D, style) => style === "tvind" ? TVIND.base : Math.min(Math.max(1.8 + 0.03 * D, 1.6), 8);

/** Column-major 4x4 matrices (metres) placing tower, nacelle and rotor of one turbine.
 *  yawDeg: direction the rotor faces (= meteorological wind direction, degrees from north).
 *  spin: rotor angle (rad); increasing spin turns the rotor clockwise as seen from upwind. Origin = tower foot.
 *  Downwind machines (Tvind) carry the rotor behind the tower; it is mirrored along its axis so it still
 *  turns clockwise seen from upwind with the blade leading edge in front. */
export function turbineMatrices(D, hub, style, yawDeg, spin = 0, tiltDeg = 5) {
  const ns = nacelleSize(D, style), md = modelOf(style), tb = towerBase(D, style);
  const yaw = -yawDeg * Math.PI / 180, tilt = tiltDeg * Math.PI / 180;
  const tower = mat().scale(tb, tb, hub - ns.H * 0.35);
  const nacelle = mat().rotZ(yaw).translate(0, 0, hub).scale(ns.W, ns.L, ns.H);
  const rotor = md.downwind
    ? mat().rotZ(yaw).translate(0, -(ns.L * 0.5 + 0.02 * D + 0.6), hub).rotX(-tilt).rotY(-spin).scale(D, -D, D)
    : mat().rotZ(yaw).translate(0, ns.L * Y1 + 0.02 * D + 0.6, hub).rotX(tilt).rotY(-spin).scale(D, D, D);   // -spin: clockwise seen from upwind
  return { tower: tower.m, nacelle: nacelle.m, rotor: rotor.m };
}

// Minimal column-major 4x4 matrix with post-multiplication (m = m · op).
function mat() { return new Mat(); }
class Mat {
  constructor() { this.m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
  mul(o) {
    const a = this.m, r = new Array(16);
    for (let c = 0; c < 4; c++) for (let rI = 0; rI < 4; rI++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + rI] * o[c * 4 + k];
      r[c * 4 + rI] = s;
    }
    this.m = r; return this;
  }
  translate(x, y, z) { return this.mul([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]); }
  scale(x, y, z) { return this.mul([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]); }
  rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return this.mul([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  rotX(a) { const c = Math.cos(a), s = Math.sin(a); return this.mul([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); }
  rotY(a) { const c = Math.cos(a), s = Math.sin(a); return this.mul([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); }
}
export const _Mat = Mat;  // for tests

/** Apply a column-major matrix to a point (tests, picking helpers). */
export function apply(m, [x, y, z]) {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

// ---------------------------------------------------------------- rotor speed
export const TSR = 8;
const K = 60 / (2 * Math.PI);    // rad/s -> rpm

/** Rotor speed at and above rated wind, rpm. With a published maximum (spec sheet) that value is used,
 *  limited to a plausible blade-tip speed (published maxima of some variable-speed machines include the
 *  overspeed range, e.g. V112: 17.7 rpm = 104 m/s tip, nominal 12.8 rpm); otherwise a typical tip speed. */
export function ratedRpm(D, { offshore = false, rpmMax = null } = {}) {
  const R = D / 2;
  const typical = D < 60 ? 62 : offshore ? 90 : 80, cap = D < 60 ? 75 : offshore ? 95 : 85;   // tip speeds, m/s
  return rpmMax ? Math.min(rpmMax, cap / R * K) : typical / R * K;
}

/** Rotor speed in rpm at hub wind v (m/s). Stopped below cut-in and above cut-out (type data, else 3 / 25 m/s).
 *  Fixed-speed (stall, early pitch) machines run at their one speed whenever they produce; variable-speed
 *  machines follow a tip-speed ratio of 8 between a minimum speed (35 % of rated) and rated speed. */
export function rotorRpm(v, D, { fixedSpeed = false, offshore = false, rpmMax = null, cutIn = null, cutOut = null } = {}) {
  if (!(v >= (cutIn ?? 3)) || v > (cutOut ?? 25)) return 0;
  const rated = ratedRpm(D, { offshore, rpmMax });
  if (fixedSpeed) return rated;
  return Math.min(Math.max(TSR * v / (D / 2) * K, 0.35 * rated), rated);
}

/** Speed regime and operating data of a type (types.json entry) for rotorRpm. */
export function speedSpec(ty, offshore = false) {
  const fixedSpeed = ty.speed ? /fixed|two-speed|two speed/i.test(ty.speed)
    : /stall/i.test(ty.control || "") || (ty.kw < 1000 && String(ty.first) < "2000");
  return { fixedSpeed, offshore, rpmMax: ty.rpm_max ?? null, cutIn: ty.cut_in ?? null, cutOut: ty.cut_out ?? null };
}

// ---------------------------------------------------------------- scale reference
/** A 1.8 m standing person (simple lathe figure) for the detail viewer. */
export function personMesh() {
  const b = new Builder();
  b.lathe([[0, 0], [0, 0.16], [0.8, 0.14], [0.9, 0.2], [1.45, 0.21], [1.5, 0.08], [1.56, 0.0]], 12, "z");   // legs, torso, neck
  const head = [];
  for (let k = 0; k <= 8; k++) { const a = (k / 8) * Math.PI; head.push([1.68 - Math.cos(a) * 0.12, Math.sin(a) * 0.1]); }
  b.lathe(head, 12, "z");
  return b.mesh();
}
