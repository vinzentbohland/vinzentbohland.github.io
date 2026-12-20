// node denmark/test/wind.test.mjs
import assert from "node:assert/strict";
import { at, hubWind, isStale, levelSpeeds, seaPoints } from "../wind.js";
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const S = { 10: 5, 80: 8, 120: 9, 180: 10 };
// exact at the levels
for (const z of [10, 80, 120, 180]) near(hubWind(S, z), S[z], 1e-9, `${z} m level`);
// inside a segment: that segment's power law
near(hubWind(S, 100), 8 * (100 / 80) ** (Math.log(9 / 8) / Math.log(1.5)), 1e-9, "between 80 and 120 m");
near(hubWind(S, 45), 5 * (45 / 10) ** (Math.log(8 / 5) / Math.log(8)), 1e-9, "between 10 and 80 m (old 45 m hubs)");
near(hubWind(S, 145), 9 * (145 / 120) ** (Math.log(10 / 9) / Math.log(1.5)), 1e-9, "between 120 and 180 m (Thor)");
// outside: nearest segment extended
near(hubWind(S, 200), 9 * (200 / 120) ** (Math.log(10 / 9) / Math.log(1.5)), 1e-9, "above 180 m");
near(hubWind(S, 5), 5 * (5 / 10) ** (Math.log(8 / 5) / Math.log(8)), 1e-9, "below 10 m");
// shear clamped, missing levels skipped
near(hubWind({ 80: 8, 120: 4 }, 120), 8 * 1.5 ** -0.2, 1e-9, "strong negative shear clamped to -0.2");
near(hubWind({ 10: null, 80: 8, 120: 9, 180: null }, 100), hubWind(S, 100), 1e-9, "missing levels skipped");
near(hubWind({ 80: 8 }, 80), 8, 1e-12, "one level");
assert.equal(hubWind({ 80: null }, 80), null);
// interpolation in time
const wx = { times: [0, 3600e3], wind_speed_80m: [[4], [8]], wind_direction_80m: [[350], [10]] };
const w = at(wx, 1800e3);
near(w.wind_speed_80m[0], 6, 1e-12, "linear in time");
near(w.wind_direction_80m[0], 0, 1e-9, "direction wraps through north");
near(at(wx, -5).wind_speed_80m[0], 4, 1e-12, "clamped before start");
near(at(wx, 9e9).wind_speed_80m[0], 8, 1e-12, "clamped after end");
assert.deepEqual(levelSpeeds({ wind_speed_10m: [3], wind_speed_80m: [7] }, 0), { 10: 3, 80: 7, 120: null, 180: null });
// staleness
const snap = { sites: { times: [0, 3600e3] } };
assert.equal(isStale(snap, 1800e3), false);
assert.equal(isStale(snap, 3600e3 + 5.9 * 3600e3), false);
assert.equal(isStale(snap, 3600e3 + 6.1 * 3600e3), true);
assert.equal(isStale(null), true);
// sea grid matches tools/denmark_wind.py (same rule)
assert.ok(seaPoints({ lat: [56], lon: [10] }).length > 100);
console.log("wind tests: all passed");
