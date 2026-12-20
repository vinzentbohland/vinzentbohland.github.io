// node web/test/events.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
globalThis.document = undefined;
const EV = await import("../events.js");
const { productionBlock, seriesFor, referenceCf } = await import("../production.js");

assert.equal(EV.fmtDate("2022-04-06"), "6 Apr 2022");
assert.equal(EV.fmtDate("2022-04"), "Apr 2022");
assert.equal(EV.fmtDate("2007"), "2007");
assert.equal(EV.fmtSpan({ date: "2018-02", end: "2018-10-01" }), "Feb 2018 – 1 Oct 2018");
assert.equal(EV.fmtSpan({ date: "2018-02", end: "2018-02" }), "Feb 2018");
assert.ok(Math.abs(EV.km([12, 55], [12, 56]) - 111.2) < 0.1, "1° latitude");

// load the real exported file through the module's loader
const json = JSON.parse(readFileSync(new URL("../data/events.json", import.meta.url)));
globalThis.fetch = async () => ({ ok: true, json: async () => structuredClone(json) });
const E = await EV.loadEvents();
assert.equal(E.events.length, json.events.length);
for (const ev of E.events) {
  assert.ok(EV.KINDS[ev.kind] && EV.COMPONENTS[ev.component], ev.id);
  assert.ok(Number.isFinite(ev.lat) && Number.isFinite(ev.lon), ev.id);
  assert.ok(ev.sources.length, ev.id);
  const html = EV.card(ev);
  assert.ok(html.includes(ev.sources[0].url.replace(/&/g, "&amp;")), `${ev.id}: source linked`);
  assert.ok(!/undefined|NaN|null/.test(html), `${ev.id}: no undefined/NaN in card`);
}

// relations: Stege turbine is the identified one of its report
const stege = EV.forTurbine(E, "570714700000006890", [12.27806, 55.00212]);
assert.equal(stege[0].ev.id, "stege-2023-storm-otto");
assert.equal(stege[0].rel, "this");
// Rønland V80: candidate for the 2012 blade, group for 2026 repairs
const v80 = EV.forTurbine(E, "570715000000062575", [8.25, 56.66]);
assert.equal(v80.find(x => x.ev.id === "ronland-2012-v80-blade").rel, "candidate");
assert.equal(v80.find(x => x.ev.id === "ronland-2026-v80-repairs").rel, "group");
// farm relation
const hr = E.events.find(e => e.id === "horns-rev-1-2004-nacelles-ashore");
assert.equal(EV.forTurbine(E, hr.gsrn[0], hr.pos).find(x => x.ev === hr).rel, "farm");
// nearby: an area report reaches turbines within 3 km only, and says the turbine is not identified
const area = E.events.find(e => e.link === "area");
const near = EV.forTurbine(E, "x", [area.lon + 0.01, area.lat]).find(x => x.ev === area);
assert.equal(near.rel, "nearby"); assert.ok(near.km < 1);
assert.ok(EV.card(area, near).includes("not identified"));
assert.ok(!EV.forTurbine(E, "x", [area.lon + 0.2, area.lat]).some(x => x.ev === area), "12 km away: not nearby");

// sites: every event in exactly one marker; colour = most serious kind present
const S = EV.sites(E);
assert.equal(S.reduce((a, s) => a + s.events.length, 0), E.events.length);
const anholt = S.find(s => s.events.some(e => e.id === "anholt-2022-rotor-fell"));
assert.equal(anholt.kind, "incident");
assert.equal(anholt.events.length, E.events.filter(e => e.farm === "Anholt").length);

// search words in both languages
assert.ok(EV.searchWords(E.events.find(e => e.id === "mern-2026-fire")).includes("brand"));
// news search
assert.equal(EV.locality("Stege Markjorder"), "Stege");
assert.equal(EV.locality("Hornslet By, Hornslet"), "Hornslet");
assert.equal(EV.locality("12a"), null);
const [g] = EV.newsLinks({ farm: "Anholt", offshore: true });
assert.ok(g.url.startsWith("https://news.google.com/search?q=") && decodeURIComponent(g.url).includes('"Anholt"'));
assert.ok(decodeURIComponent(EV.newsLinks({ parcel: "Stege Markjorder", muni: "Vordingborg" })[0].url).includes('"Stege"'));

// production: park series preferred, capacity factor from MWh and hours
const P = { months: ["2024-01", "2024-02"], turbines: { a: [74.4, 0] }, parks: { p: { mwh: [744, null], n: 2, kw: 2000 } } };
assert.equal(seriesFor(P, { gsrn: "a" }, "p").kind, "park");
assert.equal(seriesFor(P, { gsrn: "a" }, null).kind, "turbine");
assert.equal(seriesFor(P, { gsrn: "b" }, null), null);
const T = Array.from({ length: 20 }, (_, k) => ({ gsrn: `t${k}`, kw: 1000, offshore: false, connected: "2020-01-01" }));
const P2 = { months: ["2024-01"], turbines: Object.fromEntries(T.map((t, k) => [t.gsrn, [k < 10 ? 74.4 : 372]])), parks: {} };
const ref = referenceCf(P2, T);
assert.ok(Math.abs(ref.on[0] - 0.5) < 1e-9, "median CF: 372 MWh / (1 MW · 744 h)");
assert.equal(referenceCf({ months: ["2024-01"], turbines: { t0: [1] }, parks: {} }, T).on[0], null, "too few turbines: no median");
const blk = productionBlock(P, { on: [0.3, 0.3], off: [null, null] }, { gsrn: "a", kw: 100, offshore: false }, null, []);
assert.ok(blk.html.includes("No production recorded in Feb 2024"), "zero month flagged");
assert.ok(blk.html.includes("own metered production"));
assert.ok(productionBlock(P, { on: [null, null] }, { gsrn: "z", kw: 100 }, null, []).html.includes("publishes no monthly production"));
console.log("events tests: all passed");
// park capacity changes month by month; implausible values are flagged
{
  const P3 = { months: ["2024-01", "2024-02"], turbines: { hi: [600, 600] }, parks: { p: { mwh: [744, 696], cap: [1488, 696], n: 1, kw: 1000 } } };
  const s = seriesFor(P3, { gsrn: "x" }, "p");
  assert.deepEqual(s.cap, [1488, 696]);
  const b = productionBlock(P3, { on: [null, null] }, { gsrn: "x", kw: 1000, offshore: false }, "p", []);
  assert.ok(!b.html.includes("implausibly"));
  const b2 = productionBlock(P3, { on: [null, null] }, { gsrn: "hi", kw: 500, offshore: false, connected: "2010-01-01" }, null, []);
  assert.ok(b2.html.includes("implausibly"), "CF > 100% flagged");
  // first month after connection is prorated
  const s2 = seriesFor({ months: ["2024-01"], turbines: { n: [1] }, parks: {} }, { gsrn: "n", kw: 1000, connected: "2024-01-16" }, null);
  assert.equal(s2.cap[0], 16 * 24);
  console.log("production tests: all passed");
}
