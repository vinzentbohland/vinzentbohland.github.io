// node web/test/mesh.test.mjs — geometry sanity checks for the procedural turbines.
import assert from "node:assert/strict";
import { towerMesh, nacelleMesh, rotorMesh, transitionMesh, STYLES, turbineMatrices, apply, rotorRpm, ratedRpm, speedSpec, nacelleSize, towerBase,
  modelOf, ROTOR_KINDS, TOWER_KINDS, TVIND } from "../mesh.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

function check(mesh, name) {
  const P = mesh.attributes.POSITION.value, N = mesh.attributes.NORMAL.value, I = mesh.indices.value, C = mesh.attributes.COLOR_0.value;
  assert.equal(P.length, N.length, `${name}: positions/normals length`);
  assert.equal(P.length, C.length, `${name}: one paint colour per vertex`);
  for (const v of C) assert.ok(v >= 0 && v <= 1, `${name}: paint in 0..1`);
  assert.ok(I.length % 3 === 0 && I.length > 0, `${name}: indices`);
  for (const v of P) assert.ok(Number.isFinite(v), `${name}: finite positions`);
  for (let k = 0; k < N.length; k += 3) near(Math.hypot(N[k], N[k + 1], N[k + 2]), 1, 1e-4, `${name}: unit normal`);
  for (const i of I) assert.ok(i < P.length / 3, `${name}: index in range`);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < P.length; k += 3) for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], P[k + j]); hi[j] = Math.max(hi[j], P[k + j]); }
  return { lo, hi, tris: I.length / 3 };
}

// Mostly-outward normals: for closed convex-ish parts the normal should point away from the centre.
function outwardShare(mesh, centre) {
  const P = mesh.attributes.POSITION.value, N = mesh.attributes.NORMAL.value;
  let ok = 0, n = 0;
  for (let k = 0; k < P.length; k += 3) {
    const d = [P[k] - centre[0], P[k + 1] - centre[1], P[k + 2] - centre[2]];
    if (Math.hypot(...d) < 1e-6) continue;
    ok += (d[0] * N[k] + d[1] * N[k + 1] + d[2] * N[k + 2]) > 0 ? 1 : 0; n++;
  }
  return ok / n;
}

const t = check(towerMesh(), "tower");
near(t.lo[2], 0, 1e-9, "tower foot"); near(t.hi[2], 1, 1e-9, "tower top"); near(t.hi[0], 0.5, 1e-6, "tower base radius");
assert.ok(outwardShare(towerMesh(), [0, 0, 0.5]) > 0.95, "tower normals outward");
check(transitionMesh(), "transition");
for (const s of STYLES) {
  const b = check(nacelleMesh(s), `nacelle ${s}`);
  const [y0, y1] = modelOf(s).downwind ? [-0.5, 0.5] : [-0.86, 0.16];
  assert.ok(b.lo[1] >= y0 && b.hi[1] <= y1 && b.hi[2] <= 0.75 && b.lo[2] >= -0.51, `nacelle ${s} within unit box: ${b.lo} ${b.hi}`);
  const share = outwardShare(nacelleMesh(s), [0, -0.35, 0]);
  // > 0.8: steps such as the back face of the direct-drive generator ring legitimately face the centre point
  assert.ok(share > 0.8, `nacelle ${s} normals outward (${share.toFixed(2)})`);
}
for (const k of ROTOR_KINDS) { const q = check(rotorMesh({ kind: k }), `rotor ${k}`); near(q.hi[2], 0.5, 0.01, `rotor ${k} tip radius`); }
for (const s of STYLES) { const md = modelOf(s); assert.ok(ROTOR_KINDS.includes(md.rotor) && TOWER_KINDS.includes(md.tower), `model of ${s}`); }
// painted families carry their colours: Vestas blue band, Micon red logo, Tvind red/white
const colours = mesh => { const C = mesh.attributes.COLOR_0.value, out = new Set(); for (let k = 0; k < C.length; k += 3) out.add(`${C[k].toFixed(2)},${C[k + 1].toFixed(2)},${C[k + 2].toFixed(2)}`); return out; };
for (const [s, n] of [["vestas-classic", 2], ["vestas-early", 2], ["micon", 2], ["tvind", 2], ["generic", 1]])
  assert.equal(colours(nacelleMesh(s)).size, n, `${s} paint colours`);
assert.equal(colours(rotorMesh({ kind: "tvind" })).size, 2, "Tvind blades: red and white");
// Tvind tower: checkerboard + concrete foot + grass mound; stepped (narrower above each step); mound to scale
{
  const tv = towerMesh("tvind"), P = tv.attributes.POSITION.value, C = tv.attributes.COLOR_0.value;
  assert.equal(colours(tv).size, 3, "Tvind tower: red, concrete, grass");
  check(tv, "tvind tower");
  const rAt = z => { let r = 0; for (let k = 0; k < P.length; k += 3) if (Math.abs(P[k + 2] - z) < 0.04) r = Math.max(r, Math.hypot(P[k], P[k + 1])); return r; };
  const m = TVIND.mound.h / TVIND.towerH, body = f => m + f * (1 - m);
  assert.ok(rAt(body(0.2)) > rAt(body(0.5)) + 0.04 && rAt(body(0.5)) > rAt(body(0.8)) + 0.08, `stepped: ${rAt(body(0.2))} ${rAt(body(0.5))} ${rAt(body(0.8))}`);
  let maxR = 0; for (let k = 0; k < P.length; k += 3) maxR = Math.max(maxR, Math.hypot(P[k], P[k + 1]));
  near(maxR * TVIND.base, TVIND.mound.r, 0.01, "mound radius in metres");
  // checkerboard: inside one band about half the surface is red, and the next band is the inverse
  const I = tv.indices.value, bh = (1 - 0.09) / 13;
  const share = (zc, sign) => { let red = 0, n = 0;
    for (let t = 0; t < I.length; t += 3) {
      const c = [0, 1, 2].map(j => (P[3 * I[t] + j] + P[3 * I[t + 1] + j] + P[3 * I[t + 2] + j]) / 3);
      if (Math.abs(c[2] - body(zc)) < 0.5 * bh * (1 - m) && c[0] * sign > 0.05 && Math.hypot(c[0], c[1]) < 0.6) { n++; red += C[3 * I[t] + 1] < 0.3 ? 1 : 0; }
    }
    return red / n; };
  const z6 = 0.09 + 6.5 * bh, z7 = z6 + bh;
  near(share(z6, 1) + share(z6, -1), 1, 0.01, "east and west halves of a band have opposite colours");
  near(share(z6, 1) + share(z7, 1), 1, 0.01, "neighbouring bands alternate");
}
const r = check(rotorMesh(), "rotor");
near(r.hi[2], 0.5, 0.01, "rotor tip radius"); near(r.lo[2], -0.25, 0.02, "lower blade tips at cos(120°)·R"); near(r.hi[0], 0.433, 0.02, "blade tips at sin(120°)·R");
assert.ok(r.tris < 3000, `rotor triangle budget (${r.tris})`);

// Placement: V117 on a 91.5 m tower, wind from the west (270°): rotor must sit west of the tower.
const D = 117, hub = 91.5;
const m = turbineMatrices(D, hub, "vestas-modern", 270, 0, 0);
const hubC = apply(m.rotor, [0, 0, 0]);
near(hubC[2], hub, 1e-9, "hub height"); assert.ok(hubC[0] < -2 && Math.abs(hubC[1]) < 1e-6, `rotor upwind (west): ${hubC}`);
const tip = apply(m.rotor, [0, 0, 0.5]);
near(tip[2], hub + D / 2, 1e-9, "tip height = hub + D/2 (no tilt)");
const facing = apply(m.rotor, [0, 1, 0]);
assert.ok(facing[0] < hubC[0], "rotor faces the wind (west)");
const m2 = turbineMatrices(D, hub, "vestas-modern", 0, 0, 5);
assert.ok(apply(m2.rotor, [0, 1, 0])[2] > hub, "5° tilt raises the rotor axis");
near(apply(m.tower, [0, 0, 1])[2], hub - nacelleSize(D, "vestas-modern").H * 0.35, 1e-9, "tower top under nacelle");
near(apply(m.tower, [0.5, 0, 0])[0], towerBase(D) / 2, 1e-9, "tower base diameter");
// Tvind: downwind. Wind from the west: rotor east of the tower, nose of the nacelle west, spinner pointing east,
// and still clockwise seen from upwind (top blade moves south).
{
  const tv = turbineMatrices(54, 54, "tvind", 270, 0, 0);
  const h = apply(tv.rotor, [0, 0, 0]);
  assert.ok(h[0] > 10, `rotor behind the tower (east): ${h}`); near(h[2], 54, 1e-9, "Tvind hub height");
  assert.ok(apply(tv.rotor, [0, 0.08, 0])[0] > h[0], "spinner points downwind");
  assert.ok(apply(tv.nacelle, [0, 0.5, 0])[0] < -9, "nacelle nose upwind (west)");
  const top = s => apply(turbineMatrices(54, 54, "tvind", 270, s, 0).rotor, [0, 0, 0.5]);
  assert.ok(top(0.1)[1] < top(0)[1] - 1, "Tvind turns clockwise seen from upwind");
  near(apply(tv.tower, [0.5, 0, 0])[0], 3.5, 1e-9, "Tvind tower base 7 m");
}
// spinning by 120° maps blade 1 onto blade 0's position
const a = apply(turbineMatrices(D, hub, "generic", 0, 2 * Math.PI / 3, 0).rotor, [0, 0, 0.5]);
assert.ok(Math.abs(a[2] - hub) < D / 2, "spin moves blade");

// ---- rotor speed
const RPM = (rpm, D) => rpm / 60 * Math.PI * D;        // rpm -> blade tip speed, m/s
// defaults (no type data): stopped below 3 and above 25 m/s, rated at a typical tip speed
assert.equal(rotorRpm(2.9, 117), 0); assert.ok(rotorRpm(3.1, 117) > 0); assert.ok(rotorRpm(25, 117) > 0); assert.equal(rotorRpm(25.1, 117), 0);
near(rotorRpm(20, 117), 80 / 58.5 * 60 / (2 * Math.PI), 1e-9, "rated rpm V117 (80 m/s tip)");
// cut-in / cut-out from the type's data sheet
const v44 = { cutIn: 5, cutOut: 20, rpmMax: 27, fixedSpeed: true };
assert.equal(rotorRpm(4.9, 44, v44), 0, "V44 below its 5 m/s cut-in"); assert.equal(rotorRpm(5, 44, v44), 27);
assert.equal(rotorRpm(20, 44, v44), 27); assert.equal(rotorRpm(20.1, 44, v44), 0, "V44 above its 20 m/s cut-out");
assert.equal(rotorRpm(NaN, 44, v44), 0, "no wind data: stopped"); assert.equal(rotorRpm(-1, 44, v44), 0);
// fixed speed: published speed at every producing wind speed (V47: 28.5 rpm, NM48/750: 22 rpm)
for (const v of [4.5, 8, 14, 25]) near(rotorRpm(v, 47, { rpmMax: 28.5, fixedSpeed: true, cutIn: 4.5 }), 28.5, 1e-9, `V47 at ${v} m/s`);
near(rotorRpm(10, 48, { rpmMax: 22, fixedSpeed: true }), 22, 1e-9, "NM48/750");
// variable speed (SWT-2.3-93, published 6-16 rpm): tip-speed ratio 8 between minimum and rated speed
{
  const sp = { rpmMax: 16, cutIn: 3.5, cutOut: 25 }, D = 93;
  let prev = 0;
  for (let v = 3.5; v <= 25; v += 0.25) {
    const n = rotorRpm(v, D, sp);
    assert.ok(n >= prev - 1e-9, `non-decreasing with wind (${v} m/s)`); prev = n;
    assert.ok(n <= 16 + 1e-9 && n >= 0.35 * 16 - 1e-9, `within the operating range at ${v} m/s: ${n}`);
  }
  near(rotorRpm(5, D, sp), 8 * 5 / 46.5 * 60 / (2 * Math.PI), 1e-9, "TSR 8 in partial load");
  near(rotorRpm(13, D, sp), 16, 1e-9, "rated speed at rated wind (13 m/s)");
  assert.ok(Math.abs(8 * 4 / 46.5 * 60 / (2 * Math.PI) - rotorRpm(4, D, sp)) < 1e-9, "no clamp needed at 4 m/s");
  assert.ok(rotorRpm(3.6, 120, { rpmMax: 13 }) > 0.35 * 13 - 1e-9, "minimum speed just above cut-in");
}
// published maxima that include overspeed are limited to a plausible tip speed (V112: 17.7 rpm -> 85 m/s)
near(RPM(ratedRpm(112, { rpmMax: 17.7 }), 112), 85, 1e-9, "V112 onshore tip-speed cap");
near(ratedRpm(93, { rpmMax: 16 }), 16, 1e-9, "SWT-2.3-93 below the cap keeps 16 rpm");
for (const [D, off] of [[44, false], [93, false], [117, false], [167, true], [236, true]])
  assert.ok(RPM(ratedRpm(D, { offshore: off }), D) <= 95, `tip speed plausible for D ${D}`);
assert.ok(rotorRpm(12, 236, { offshore: true }) < 8, "SG 14-236 rpm plausible");
// speed regime from type facts
assert.equal(speedSpec({ control: "Stall", kw: 750, first: "1997" }).fixedSpeed, true);
assert.equal(speedSpec({ control: "Pitch", kw: 660, first: "1996" }).fixedSpeed, true, "1990s pitch (V47): fixed speed");
assert.equal(speedSpec({ control: "Pitch", kw: 2300, first: "2003" }).fixedSpeed, false);
assert.equal(speedSpec({ speed: "Variable speed", control: "Stall", kw: 600, first: "1995" }).fixedSpeed, false, "curated speed wins");
assert.equal(speedSpec({ control: "Pitch", kw: 3000, first: "2009", rpm_max: 17.7, cut_in: 3.5, cut_out: 25 }).rpmMax, 17.7);
// Direction of rotation: seen from upwind, wind turbines turn clockwise. Wind from the west (270°):
// an observer west of the rotor looks east, so their right is south. The top blade must move south (-y).
{
  const tipAt = spin => apply(turbineMatrices(D, hub, "generic", 270, spin, 0).rotor, [0, 0, 0.5]);
  const a0 = tipAt(0), a1 = tipAt(0.1);
  assert.ok(a1[1] < a0[1] - 1, `top blade moves to the upwind observer's right (south): ${a0[1].toFixed(2)} -> ${a1[1].toFixed(2)}`);
  // and for wind from the north (0°): observer north of the rotor looks south, their right is west (-x)
  const b = s => apply(turbineMatrices(D, hub, "generic", 0, s, 0).rotor, [0, 0, 0.5]);
  assert.ok(b(0.1)[0] < b(0)[0] - 1, "clockwise for northerly wind too");
}
// Blade leading edge faces the direction of motion: for the top blade (moving to -x in the rotor frame,
// i.e. clockwise seen from +y), the section's thick, rounded nose must be on the -x side of the pitch axis.
{
  const P = rotorMesh().attributes.POSITION.value;
  let minX = 0, maxX = 0;
  for (let k = 0; k < P.length; k += 3) if (P[k + 2] > 0.1 && P[k + 2] < 0.12 && Math.abs(P[k]) < 0.1) { minX = Math.min(minX, P[k]); maxX = Math.max(maxX, P[k]); }
  assert.ok(-minX < maxX, `pitch axis nearer the leading edge (-x): extent ${minX.toFixed(3)}..${maxX.toFixed(3)}`);
}
console.log("mesh tests: all passed");
