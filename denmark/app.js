// Danish wind turbines: interactive map (MapLibre + deck.gl) with 3D turbines, time slider, search, filters,
// turbine / type / report-site panels and the overview charts.
import { towerMesh, transitionMesh, nacelleMesh, rotorMesh, STYLES, turbineMatrices, rotorRpm, towerBase, modelOf,
  ROTOR_KINDS, TOWER_KINDS, speedSpec } from "./mesh.js";
import { loadSnapshot, isStale, at, hubWind, levelSpeeds, seaPoints } from "./wind.js";
import { basemapStyle, fallbackStyle, scheme } from "./basemap.js";
import { WindParticles } from "./particles.js";
import { TurbineViewer } from "./viewer.js";
import * as TI from "./typeinfo.js";
import * as EV from "./events.js";
import { productionBlock, referenceCf, yearlyBlock } from "./production.js";

const { MapboxOverlay, ScatterplotLayer, SimpleMeshLayer, TextLayer, LightingEffect, AmbientLight, DirectionalLight } = deck;
const $ = id => document.getElementById(id);
const showError = msg => { const e = $("errors"); e.style.display = "block"; e.textContent += msg + "\n"; };
window.addEventListener("error", e => { if (!/ResizeObserver loop/.test(e.message)) showError(`Error: ${e.message}`); });
window.addEventListener("unhandledrejection", e => showError(`Error: ${e.reason?.message || e.reason}`));

const Z3D = 11.5;                    // 3D models from this zoom level
const NOW_YEAR = new Date().getFullYear();
const FIRST_YEAR = 1977;             // first grid connection in the register (December 1977)
const MESH = { tp: transitionMesh(), ...Object.fromEntries(STYLES.map(s => [s, nacelleMesh(s)])),
  ...Object.fromEntries(TOWER_KINDS.map(k => [`tower:${k}`, towerMesh(k)])), ...Object.fromEntries(ROTOR_KINDS.map(k => [`rotor:${k}`, rotorMesh({ kind: k })])) };
const WHITE = [236, 238, 240], DIMMED = [92, 96, 100], SELECT = [231, 102, 36], TP_YELLOW = [226, 186, 40];
const RAMP = ["#1757ac", "#2370cd", "#338ced", "#6aabf1", "#b6d5f8"];
const COLOUR_MODES = {
  lineage: { label: "Manufacturer" },
  year: { label: "Year connected", min: 1980, max: NOW_YEAR, fmt: v => String(Math.round(v)) },
  kw: { label: "Rated power", min: Math.log10(10), max: Math.log10(15000), fmt: v => TI.power(Math.round(10 ** v / (10 ** v > 1000 ? 100 : 5)) * (10 ** v > 1000 ? 100 : 5)) },
  hub: { label: "Hub height", min: 15, max: 150, fmt: v => `${Math.round(v)} m` },
};
const KW_STEPS = [0, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12000];

const state = {
  colour: "lineage", selected: null, typeFocus: null, compare: null, site: null, showReports: true,
  year: null, ghosts: false,          // time slider: null = now; ghosts = also draw removed turbines (faint)
  filter: { lineages: new Set([...TI.LINEAGES, "Other"]), place: "all", y0: FIRST_YEAR, y1: NOW_YEAR, kwMin: 0 },
  filterVersion: 0, windVersion: 0, vis: [], reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
};

// ---------------------------------------------------------------- data
async function load() {
  const j = f => fetch(`data/${f}`).then(r => { if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); });
  const [F, TY, sites, E, HIST, R] = await Promise.all([j("fleet.json"), j("types.json"), j("sites.json"), EV.loadEvents(),
    j("history.json"), j("removed.json")]);
  // removed turbines follow the operating ones in every column (index i is shared); they have no weather site
  const nNow = F.gsrn.length;
  for (const k of ["gsrn", "lat", "lon", "type", "kw", "rotor", "hub", "connected", "muni", "park", "farm", "offshore",
    "area", "model", "maker", "flags", "parcel"]) F[k] = F[k].concat(R[k]);
  F.site = F.site.concat(R.gsrn.map(() => -1));
  F.removed = new Array(nNow).fill(null).concat(R.removed);
  F.prodY = R.prod; F.removedReport = R.report; F.nNow = nNow;
  const T = F.gsrn.map((g, i) => {
    const ty = TY.types[F.type[i]];
    return {
      i, gsrn: g, pos: [F.lon[i], F.lat[i]], ty, kw: F.kw[i], D: F.rotor[i], hub: F.hub[i], connected: F.connected[i],
      removed: F.removed[i], gone: F.removed[i] != null,
      year: F.connected[i] ? +F.connected[i].slice(0, 4) : null, offshore: !!F.offshore[i],
      lineage: TI.LINEAGES.includes(ty.lineage) ? ty.lineage : "Other",
      // speed regime (stall and 1990s machines: fixed speed) and the type's rotor speed / cut-in / cut-out
      spec: speedSpec(ty, !!F.offshore[i]),
      phase: Math.random() * 2 * Math.PI, yaw: 270, v: null, rpm: 0, M: null,
    };
  });
  const byGsrn = new Map(T.map(d => [d.gsrn, d]));
  for (const ev of E.events) ev.turbines = ev.gsrn.map(g => byGsrn.get(g)).filter(Boolean);   // incl. removed ones
  return { F, TY, T, sites, E, evSites: EV.sites(E), HIST };
}

/** Measured production: loaded the first time a turbine is opened. */
function production() {
  if (!state.prodP) state.prodP = fetch("data/production.json").then(r => {
    if (!r.ok) throw new Error(`production.json: HTTP ${r.status}`);
    return r.json();
  }).then(P => { state.P = P; state.refCf = referenceCf(P, state.T); return P; });
  return state.prodP;
}

// ---------------------------------------------------------------- colours + filter
function rampColor(x) {
  x = Math.min(Math.max(x, 0), 1) * (RAMP.length - 1);
  const i = Math.min(Math.floor(x), RAMP.length - 2), f = x - i;
  const p = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
  const a = p(RAMP[i]), b = p(RAMP[i + 1]);
  return a.map((v, k) => Math.round(v + (b[k] - v) * f));
}
function colourOf(d) {
  const m = state.colour;
  if (m === "lineage") return TI.lineageColor(d.lineage);
  const c = COLOUR_MODES[m], v = m === "year" ? d.year : m === "kw" ? Math.log10(Math.max(d.kw, 10)) : d.hub;
  return rampColor((v - c.min) / (c.max - c.min));
}
function passes(d) {
  const f = state.filter;
  if (state.typeFocus) return d.ty === state.typeFocus;
  if (!f.lineages.has(d.lineage)) return false;
  if (f.place === "onshore" && d.offshore) return false;
  if (f.place === "offshore" && !d.offshore) return false;
  if (d.year != null && (d.year < f.y0 || d.year > f.y1)) return false;
  return d.kw >= f.kwMin;
}

// ---------------------------------------------------------------- time
const yearEnd = y => `${y}-12-31`;
/** Operating at the time shown: now, or at the end of the selected year. */
function exists(d) {
  if (state.year == null) return !d.gone;
  const e = yearEnd(state.year);
  return (!d.connected || d.connected <= e) && (!d.removed || d.removed > e);
}
/** Removed before the time shown (drawn faintly when "removed turbines" is on). */
function ghost(d) {
  return state.ghosts && d.gone && !exists(d) && (state.year == null || d.removed <= yearEnd(state.year));
}
function timeChanged() {
  state.shown = state.T.filter(exists);
  state.ghostList = state.T.filter(ghost);
  const y = state.year;
  // report markers: only reports up to the year shown
  state.evSitesShown = y == null ? state.evSites : state.evSites.map(s => {
    const events = s.events.filter(e => +e.date.slice(0, 4) <= y);
    return { ...s, events, kind: EV.KIND_ORDER.find(k => events.some(e => e.kind === k)) };
  }).filter(s => s.events.length);
  $("wind-past").textContent = y == null ? "" : `Showing the turbines at the end of ${y}. Rotors stand still; the wind shown is today's.`;
  $("wind-now").hidden = y != null;
  $("t-out").textContent = y == null ? "Now" : `End of ${y}`;
  $("t-year").value = y ?? NOW_YEAR;
  $("t-now").disabled = y == null;
  $("t-ghost").checked = state.ghosts;
  for (const d of state.T) d.M = null;
  updateVisible(); changed();
}
function setYear(y, { keepPlaying = false } = {}) {
  if (!keepPlaying) stopPlay();
  state.year = y == null || y >= NOW_YEAR ? null : Math.max(FIRST_YEAR, y);
  timeChanged();
}
function stopPlay() { if (state.play) { clearInterval(state.play); state.play = null; $("t-play").textContent = "▶"; $("t-play").setAttribute("aria-label", "Play"); } }
function togglePlay() {
  if (state.play) return stopPlay();
  if (state.year == null) setYear(1980);
  $("t-play").textContent = "❚❚"; $("t-play").setAttribute("aria-label", "Pause");
  state.play = setInterval(() => {
    const next = (state.year ?? NOW_YEAR) + 1;
    setYear(next, { keepPlaying: true });
    if (next >= NOW_YEAR) stopPlay();
  }, 650);
}

function setupTime(year, ghosts) {
  const s = $("t-year");
  s.min = FIRST_YEAR; s.max = NOW_YEAR; s.step = 1;
  s.oninput = () => setYear(+s.value);
  $("t-now").onclick = () => setYear(null);
  $("t-play").onclick = togglePlay;
  $("t-ghost").onchange = e => { state.ghosts = e.target.checked; timeChanged(); };
  const r = state.F.removedReport;
  $("t-ghost").parentElement.title = `${TI.num(state.F.gsrn.length - state.F.nNow)} turbines removed since 1977 (Danish Energy Agency, current and historical register files). `
    + `${TI.num(r.missing_coords)} without coordinates and ${TI.num(r.no_placement)} micro turbines without placement are not drawn. `
    + `Turbines taken down before about 1999 are mostly missing from the register.`;
  state.ghosts = ghosts;
  state.year = year == null || !(year >= FIRST_YEAR) || year >= NOW_YEAR ? null : Math.round(year);
  timeChanged();
}

// ---------------------------------------------------------------- map
function makeMap() {
  const map = new maplibregl.Map({
    container: "map", style: basemapStyle(),
    center: [10.4, 56.1], zoom: 6.4, minZoom: 5.5, maxZoom: 17.5, maxPitch: 75,
    maxBounds: [[6.5, 54.0], [16.0, 58.2]],   // the area the basemap covers in detail (tools/basemap)
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
  map.once("load", () => document.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));
  return map;
}


const lighting = new LightingEffect({
  ambient: new AmbientLight({ intensity: 1.3 }),
  sun: new DirectionalLight({ direction: [-1, 1.2, -2], intensity: 2.0 }),
  fill: new DirectionalLight({ direction: [1, -1, -0.6], intensity: 0.5 }),
});
const MATERIAL = { ambient: 0.4, diffuse: 0.6, shininess: 20, specularColor: [50, 50, 50] };

function dotRadius(kw, zoom) {
  return (1.5 + Math.sqrt(kw / 1000) * 0.85) * Math.min(Math.max(2 ** ((zoom - 7) * 0.5), 0.85), 3.2);
}

/** Static layers (rebuilt on zoom / filter / colour / selection / wind changes). */
function staticLayers() {
  const { map } = state, z = map.getZoom(), fv = state.filterVersion, sel = state.selected;
  const show3d = z >= Z3D;
  const layers = [
    new ScatterplotLayer({
      id: "ghosts", data: state.ghostList, getPosition: d => d.pos, radiusUnits: "pixels",
      getRadius: d => dotRadius(d.kw, z) * (d.i === sel ? 1.6 : 1), filled: true,
      getFillColor: d => d.i === sel ? SELECT : [150, 154, 158, 40], stroked: true,
      getLineColor: d => d.i === sel ? [255, 255, 255] : [170, 174, 178, 170], lineWidthUnits: "pixels", getLineWidth: 1,
      pickable: true, updateTriggers: { getRadius: [Math.round(z * 4), sel], getFillColor: sel, getLineColor: sel },
    }),
    new ScatterplotLayer({
      id: "dots", data: state.shown, getPosition: d => d.pos, radiusUnits: "pixels",
      getRadius: d => dotRadius(d.kw, z) * (d.i === sel ? 1.6 : passes(d) ? (state.typeFocus ? 1.4 : 1) : 0.6),
      getFillColor: d => d.i === sel ? SELECT : passes(d) ? [...colourOf(d), 235] : [70, 72, 75, 110],
      stroked: true, getLineColor: d => d.i === sel ? [255, 255, 255] : [0, 0, 0, 0], lineWidthUnits: "pixels", getLineWidth: 1.5,
      pickable: true, visible: z < 14.5, opacity: show3d ? Math.max(0, 1 - (z - Z3D) / 2.5) : 1,
      updateTriggers: { getRadius: [Math.round(z * 4), sel, fv], getFillColor: [state.colour, fv, sel], getLineColor: sel },
    }),
  ];
  if (show3d && state.vis.length) {
    const vis = state.vis;
    // rotor footprint on the ground (shows the spacing within a farm)
    layers.push(new ScatterplotLayer({
      id: "footprint", data: vis, getPosition: d => d.pos, radiusUnits: "meters", getRadius: d => d.D / 2,
      getFillColor: d => [...(passes(d) ? colourOf(d) : [90, 90, 90]), d.i === sel ? 70 : 28], stroked: true,
      getLineColor: d => [...(d.i === sel ? SELECT : passes(d) ? colourOf(d) : [90, 90, 90]), 140], lineWidthUnits: "pixels", getLineWidth: 1,
      pickable: true, updateTriggers: { getFillColor: [state.colour, fv, sel], getLineColor: [state.colour, fv, sel] },
    }));
    const color = d => d.i === sel ? SELECT : passes(d) ? WHITE : DIMMED;
    const mesh = (id, m, data, mat) => new SimpleMeshLayer({
      id, data, mesh: m, getPosition: d => d.pos, getTransformMatrix: mat, getColor: color, material: MATERIAL, pickable: true,
      updateTriggers: { getColor: [fv, sel], getTransformMatrix: state.windVersion },
    });
    for (const k of TOWER_KINDS) {
      const data = vis.filter(d => modelOf(d.ty.style).tower === k);
      if (data.length) layers.push(mesh(`tower-${k}`, MESH[`tower:${k}`], data, d => d.M.tower));
    }
    const off = vis.filter(d => d.offshore);
    if (off.length) layers.push(new SimpleMeshLayer({
      id: "tp", data: off, mesh: MESH.tp, getPosition: d => d.pos, material: MATERIAL, getColor: TP_YELLOW,
      getTransformMatrix: d => { const s = towerBase(d.D, d.ty.style) * 1.25; return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, 16, 0, 0, 0, -1, 1]; },
    }));
    for (const s of STYLES) {
      const data = vis.filter(d => d.ty.style === s);
      if (data.length) layers.push(mesh(`nac-${s}`, MESH[s], data, d => d.M.nacelle));
    }
  }
  if (state.showReports) layers.push(...reportLayers(z));
  return layers;
}

/** One marker per place with reports; colour = the most serious kind there; number = how many. */
function reportLayers(z) {
  const data = state.evSitesShown, cur = state.site, isCur = s => cur && s.pos === cur.pos;
  const r = z < 8 ? 6 : z < 11 ? 7.5 : 9;
  return [
    new ScatterplotLayer({
      id: "reports", data, getPosition: s => s.pos, radiusUnits: "pixels", getRadius: s => isCur(s) ? r + 3 : r,
      filled: true, getFillColor: s => isCur(s) ? [255, 255, 255, 255] : [13, 15, 17, 235],
      stroked: true, getLineColor: s => EV.KINDS[s.kind].color, lineWidthUnits: "pixels", getLineWidth: 2.5,
      pickable: true, parameters: { depthTest: false },
      updateTriggers: { getRadius: [cur, r], getFillColor: cur, getLineColor: state.year },
    }),
    new TextLayer({
      id: "reports-n", data: data.filter(s => s.events.length > 1), getPosition: s => s.pos,
      getText: s => String(s.events.length), getSize: 11, getColor: s => isCur(s) ? [13, 15, 17] : [239, 239, 239],
      fontWeight: 700, getTextAnchor: "middle", getAlignmentBaseline: "center", parameters: { depthTest: false },
      updateTriggers: { getColor: cur },
    }),
  ];
}

function rotorLayers(t) {
  const sel = state.selected, fv = state.filterVersion;
  return ROTOR_KINDS.map(k => {
    const data = state.vis.filter(d => modelOf(d.ty.style).rotor === k);
    return data.length ? new SimpleMeshLayer({
      id: `rotor-${k}`, data, mesh: MESH[`rotor:${k}`], getPosition: d => d.pos, material: MATERIAL, pickable: true,
      getTransformMatrix: d => turbineMatrices(d.D, d.hub, d.ty.style, d.yaw, d.phase + t * (state.year == null ? d.rpm : 0) / 60 * 2 * Math.PI).rotor,
      getColor: d => d.i === sel ? SELECT : passes(d) ? WHITE : DIMMED,
      updateTriggers: { getTransformMatrix: t, getColor: [fv, sel] },
    }) : null;
  }).filter(Boolean);
}

function render() {
  state.layers = staticLayers();
  draw(performance.now() / 1000);
}
function draw(t) {
  let layers = state.layers;
  if (state.map.getZoom() >= Z3D && state.vis.length) {
    // rotors go below the report markers, so the markers stay visible
    const k = layers.findIndex(l => l.id === "reports");
    const rot = rotorLayers(state.reduced ? 0 : t);
    layers = k < 0 ? [...layers, ...rot] : [...layers.slice(0, k), ...rot, ...layers.slice(k)];
  }
  state.overlay.setProps({ layers });
}

/** Turbines inside the current view (+ margin) get 3D models. */
function updateVisible() {
  const { map } = state;
  if (map.getZoom() < Z3D) { state.vis = []; return; }
  const b = map.getBounds(), pad = 0.15;
  const w = b.getWest(), e = b.getEast(), s = b.getSouth(), n = b.getNorth();
  const dx = (e - w) * pad, dy = (n - s) * pad;
  state.vis = state.shown.filter(d => d.pos[0] > w - dx && d.pos[0] < e + dx && d.pos[1] > s - dy && d.pos[1] < n + dy);
  for (const d of state.vis) if (!d.M) d.M = turbineMatrices(d.D, d.hub, d.ty.style, d.yaw);
}

function animate() {
  let last = 0;
  const loop = now => {
    if (!state.reduced && state.year == null && state.map.getZoom() >= Z3D && state.vis.length && now - last > 33) {
      last = now; draw(now / 1000);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- wind
function tipStyle() {
  const v = k => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
  return { background: v("--surface"), color: v("--ink"), border: `1px solid ${v("--line")}`, borderRadius: "8px", fontSize: "12px", padding: "6px 9px", fontFamily: "Inter, system-ui, sans-serif" };
}
const hhmm = t => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
async function loadWind() {
  const { T } = state;
  const idle = msg => {
    state.wx = null;
    $("wind-now").textContent = msg;
    for (const d of T) { d.rpm = d.gone ? 0 : rotorRpm(7, d.D, d.spec); d.v = null; d.M = null; }
    state.windVersion = Date.now(); updateVisible(); render();
  };
  try {
    const snap = await loadSnapshot();
    if (!snap) return idle("No wind data yet; rotors shown idling.");
    if (isStale(snap)) return idle(`Wind data is out of date (last update ${new Date(snap.generated).toLocaleString("en-GB")}); rotors shown idling.`);
    state.wx = snap.sites; state.wxSea = snap.sea || null; state.wxGenerated = Date.parse(snap.generated);
    applyWind();
  } catch (e) {
    idle(`Wind data unavailable (${e.message}); rotors shown idling.`);
  }
}

function applyWind() {
  const { T, F } = state, now = Date.now();
  if (isStale({ sites: state.wx }, now)) return loadWind();
  const w = at(state.wx, now);
  let sv = 0, n = 0, su = 0, sw = 0;
  for (const d of T) {
    const k = F.site[d.i];
    if (k < 0) { d.v = null; d.rpm = 0; continue; }       // removed turbines: no wind
    d.v = hubWind(levelSpeeds(w, k), d.hub);
    d.yaw = w.wind_direction_80m[k] ?? 270;
    d.rpm = rotorRpm(d.v, d.D, d.spec);
    d.M = null;
    if (d.v != null) { sv += d.v; n++; const a = d.yaw * Math.PI / 180; su += Math.sin(a) * d.v; sw += Math.cos(a) * d.v; }
  }
  state.windVersion = now;
  const dir = (Math.atan2(su, sw) * 180 / Math.PI + 360) % 360;
  $("wind-now").textContent = n ? `Modelled wind now: ${(sv / n).toFixed(1)} m/s on average at hub height, from the ${compass(dir)} (Open-Meteo forecast, updated ${hhmm(state.wxGenerated)}). The 3D rotors turn into the wind.` : "";
  // particles: site points + sea points
  const uv = (s, deg) => [-s * Math.sin(deg * Math.PI / 180), -s * Math.cos(deg * Math.PI / 180)];
  const p = state.sites.lat.map((lat, k) => {
    const [u, v] = uv(hubWind(levelSpeeds(w, k), 100) ?? 0, w.wind_direction_80m[k] ?? 0);
    return { lat, lon: state.sites.lon[k], u, v };
  });
  if (state.wxSea) {
    const ws = at(state.wxSea, now), sp = seaPoints(state.sites);
    sp.forEach((q, k) => { if (ws.wind_speed_100m[k] != null) { const [u, v] = uv(ws.wind_speed_100m[k], ws.wind_direction_100m[k]); p.push({ ...q, u, v }); } });
  }
  state.particles.setWind(p);
  updateVisible(); render();
  if (state.selected != null) showTurbine(state.selected, { keepViewer: true });
}
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const COMPASS_SHORT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = deg => COMPASS[Math.round(deg / 45) % 8];

// ---------------------------------------------------------------- overview panel
function refreshOverview() {
  const sel = state.shown.filter(passes);
  const mw = sel.reduce((s, d) => s + d.kw, 0) / 1000;
  const ref = state.year ?? NOW_YEAR;
  const ages = sel.filter(d => d.year).map(d => ref - d.year).sort((a, b) => a - b);
  const when = state.year == null ? "" : ` <span class="h2-note">end of ${state.year}</span>`;
  $("l-n").innerHTML = `Turbines${when}`; $("l-mw").innerHTML = `Capacity${when}`; $("l-age").innerHTML = `Median age${when}`;
  $("years-note").textContent = state.year == null ? "turbines still operating" : `turbines operating at the end of ${state.year}`;
  $("s-n").textContent = TI.num(sel.length);
  $("s-mw").innerHTML = `${TI.num(mw)}<small>MW</small>`;
  $("s-age").innerHTML = ages.length ? `${ages[Math.floor(ages.length / 2)]}<small>years</small>` : "–";
  const filtered = sel.length !== state.shown.length;
  $("filter-note").innerHTML = state.typeFocus ? `Showing only <b>${TI.esc(state.typeFocus.name)}</b> <button class="ctl" id="clear-type">Show all types</button>`
    : filtered ? `Filtered: ${TI.num(sel.length)} of ${TI.num(state.shown.length)} turbines <button class="ctl" id="reset">Reset</button>` : "";
  $("clear-type")?.addEventListener("click", () => focusType(null));
  $("reset")?.addEventListener("click", resetFilter);
  drawYears(sel);
  drawInstalled();
  drawLegend();
  drawReportsOverview();
  const byType = new Map();
  for (const d of sel) byType.set(d.ty, (byType.get(d.ty) || 0) + 1);
  const top = [...byType.entries()].filter(([ty]) => ty.known).sort((a, b) => b[1] - a[1]).slice(0, 8);
  $("top-types").innerHTML = top.map(([ty, n]) => `<li data-type="${TI.esc(ty.id)}"><div><div class="tl-name">${TI.esc(ty.name)}</div>
    <div class="tl-sub">${TI.esc(ty.brand)} · ${TI.power(ty.kw)} · Ø ${TI.num(ty.rotor)} m</div></div><div class="tl-n">${TI.num(n)}<br>turbines</div></li>`).join("");
  $("top-types").querySelectorAll("li").forEach(li => li.onclick = () => focusType(state.TY.types.find(t => t.id === li.dataset.type)));
}

function drawReportsOverview() {
  const E = state.E, evs = E.events;
  const n = k => evs.filter(e => e.kind === k).length;
  $("rep-sum").innerHTML = `${evs.length} reports from news media and operators, ${evs[evs.length - 1].date.slice(0, 4)}–${evs[0].date.slice(0, 4)}:
    ${EV.KIND_ORDER.map(k => `<span class="nowrap"><i class="dot" style="background:${EV.css(EV.KINDS[k].color)}"></i>${n(k)} ${EV.KINDS[k].short.toLowerCase()}</span>`).join(" ")}`;
  $("rep-latest").innerHTML = evs.slice(0, 4).map(ev => EV.card(ev, { compact: true })).join("");
  $("rep-latest").querySelectorAll("[data-ev]").forEach(a => a.onclick = () => {
    const s = state.evSites.find(x => x.events.some(e => e.id === a.dataset.ev)); if (s) showSite(s, { fly: true });
  });
}

/** Installed capacity at each year end, onshore + offshore stacked (whole register history, not filtered). */
function drawInstalled() {
  const el = $("installed"), H = state.HIST, ys = H.years;
  const key = `${el.clientWidth}/${state.year}`;
  if (el.dataset.k === key) return;                                   // redraw only on resize or year change
  el.dataset.k = key;
  const W = el.clientWidth || 380, Ht = 130, m = { l: 40, r: 4, t: 8, b: 18 }, n = ys.length;
  const tot = ys.map(r => r.on + r.off), nice = niceMax(Math.max(...tot));
  const X = k => m.l + k / (n - 1) * (W - m.l - m.r), Y = v => Ht - m.b - v / nice * (Ht - m.t - m.b);
  const area = (lo, hi) => `M${ys.map((r, k) => `${X(k).toFixed(1)},${Y(hi(r)).toFixed(1)}`).join("L")}`
    + `L${ys.map((r, k) => `${X(k).toFixed(1)},${Y(lo(r)).toFixed(1)}`).reverse().join("L")}Z`;
  let s = "";
  for (const v of [0, nice / 2, nice]) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? "var(--grid)" : "var(--axis)"}"/><text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${TI.num(v)}</text>`;
  s += `<path class="a-on" d="${area(() => 0, r => r.on)}"/>`;
  // offshore stacked on top, with a 2 px gap (surface stroke) between the two areas
  s += `<path class="a-off" d="${area(r => r.on, r => r.on + r.off)}"/>`;
  s += `<path d="M${ys.map((r, k) => `${X(k).toFixed(1)},${Y(r.on).toFixed(1)}`).join("L")}" fill="none" stroke="var(--surface-1)" stroke-width="2"/>`;
  const last = ys[n - 1];
  s += `<text class="lbl-in" x="${X(n - 1) - 4}" y="${Y(last.on / 2) + 4}" text-anchor="end">Onshore</text>`;
  if (Y(last.on) - Y(last.on + last.off) > 14) s += `<text class="lbl-in dark" x="${X(n - 1) - 4}" y="${Y(last.on + last.off / 2) + 4}" text-anchor="end">Offshore</text>`;
  for (const yr of [1980, 1990, 2000, 2010, 2020]) s += `<text x="${X(yr - ys[0].year)}" y="${Ht - 4}" text-anchor="middle">${yr}</text>`;
  if (state.year != null) {
    const k = state.year - ys[0].year;
    s += `<line x1="${X(k)}" x2="${X(k)}" y1="${m.t}" y2="${Ht - m.b}" stroke="var(--select)" stroke-width="2"/>`;
  }
  s += `<line class="xh" x1="0" x2="0" y1="${m.t}" y2="${Ht - m.b}" style="stroke:var(--curve)" stroke-width="1" visibility="hidden"/>`;
  el.innerHTML = `<svg width="${W}" height="${Ht}" role="img" aria-label="Installed wind capacity in Denmark by year, onshore and offshore">${s}
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${Ht - m.b}" fill="transparent" class="hit"/></svg><div class="vtip"></div>
    <div class="muted chart-note">${TI.num(tot[n - 1])} MW now. Danish Energy Agency register, current and historical files
    (every grid-connected turbine since ${ys[0].year}, ${TI.num(last.est)} MW of test-centre prototypes estimated).
    ${H.partial_last ? `${last.year}: so far, as in the latest register file.` : ""} Not affected by the filters.
    Click a year to show the map at the end of that year.
    <details class="ev-how"><summary>Before about 2000 the totals are probably a few percent low</summary><p>The register records almost no
    turbines taken down before 1999 (none at all in 1985-1996), so turbines removed before then are probably missing.
    For comparison, a 1996 paper gives "more than 3,800 turbines with over 600 MW" onshore at the end of 1995; the
    register gives ${TI.num(ys.find(r => r.year === 1995).n)} turbines and ${TI.num(ys.find(r => r.year === 1995).on)} MW.</p></details></div>`;
  const tip = el.querySelector(".vtip"), hit = el.querySelector(".hit"), xh = el.querySelector(".xh");
  hit.addEventListener("mousemove", e => {
    const r = hit.getBoundingClientRect(), k = Math.round((e.clientX - r.left) / r.width * (n - 1));
    if (k < 0 || k >= n) return;
    const d = ys[k];
    xh.setAttribute("x1", X(k)); xh.setAttribute("x2", X(k)); xh.setAttribute("visibility", "visible");
    tip.style.display = "block";
    tip.innerHTML = `<b>End of ${d.year}</b>: ${TI.num(d.on + d.off)} MW, ${TI.num(d.n)} turbines<br>onshore ${TI.num(d.on)} · offshore ${TI.num(d.off)} MW<br>
      <span class="muted">in ${d.year}: +${TI.num(d.added)} MW (${TI.num(d.n_added)}) · −${TI.num(d.removed)} MW (${TI.num(d.n_removed)})</span>`;
    tip.style.left = `${Math.min(Math.max(e.clientX - el.getBoundingClientRect().left - 90, 0), W - 230)}px`; tip.style.top = "-48px";
  });
  hit.addEventListener("mouseleave", () => { tip.style.display = "none"; xh.setAttribute("visibility", "hidden"); });
  hit.style.cursor = "pointer";
  hit.addEventListener("click", e => {
    const r = hit.getBoundingClientRect(), k = Math.round((e.clientX - r.left) / r.width * (n - 1));
    if (k >= 0 && k < n) setYear(ys[k].year);
  });
}

function drawYears(sel) {
  const el = $("years"), W = el.clientWidth || 380, H = 120, m = { l: 34, r: 4, t: 8, b: 18 };
  const y0 = FIRST_YEAR, y1 = NOW_YEAR, n = y1 - y0 + 1;
  const mw = new Array(n).fill(0), cnt = new Array(n).fill(0);
  for (const d of sel) if (d.year) { mw[d.year - y0] += d.kw / 1000; cnt[d.year - y0]++; }
  const nice = niceMax(Math.max(...mw, 1));
  const bw = (W - m.l - m.r) / n, Y = v => H - m.b - v / nice * (H - m.t - m.b);
  let s = "";
  for (const v of [0, nice / 2, nice]) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? "var(--grid)" : "var(--axis)"}"/><text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${TI.num(v)}</text>`;
  for (let k = 0; k < n; k++) if (mw[k] > 0) {
    const h = Math.max(Y(0) - Y(mw[k]), 1);
    s += `<rect class="bar" data-k="${k}" x="${m.l + k * bw + 0.5}" y="${Y(0) - h}" width="${Math.max(bw - 1, 1)}" height="${h}" rx="${Math.min(2, bw / 3)}"/>`;
  }
  for (const yr of [1980, 1990, 2000, 2010, 2020]) s += `<text x="${m.l + (yr - y0 + 0.5) * bw}" y="${H - 4}" text-anchor="middle">${yr}</text>`;
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Capacity connected per year, in MW">${s}
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H - m.b}" fill="transparent" class="hit"/></svg><div class="vtip"></div>`;
  const tip = el.querySelector(".vtip"), hit = el.querySelector(".hit");
  hit.addEventListener("mousemove", e => {
    const r = hit.getBoundingClientRect(), k = Math.floor((e.clientX - r.left) / bw);
    if (k < 0 || k >= n) return;
    el.querySelectorAll(".bar").forEach(b => b.classList.toggle("hl", +b.dataset.k === k));
    tip.style.display = "block";
    tip.innerHTML = `<b>${y0 + k}</b>: ${TI.num(mw[k], 1)} MW · ${TI.num(cnt[k])} turbines`;
    tip.style.left = `${Math.min(Math.max(e.clientX - el.getBoundingClientRect().left - 60, 0), W - 170)}px`; tip.style.top = "-22px";
  });
  hit.addEventListener("mouseleave", () => { tip.style.display = "none"; el.querySelectorAll(".bar.hl").forEach(b => b.classList.remove("hl")); });
}
function niceMax(v) { const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }

function drawLegend() {
  const m = state.colour, c = COLOUR_MODES[m];
  if (m === "lineage") {
    const counts = {};
    for (const d of state.shown) counts[d.lineage] = (counts[d.lineage] || 0) + 1;
    $("legend").innerHTML = `<div class="legend-cats">${[...TI.LINEAGES, "Other"].map(l => `<span title="${TI.esc(TI.LINEAGE_NOTE[l] || "Nordex, Wind World, Wincon, Danwin, Enercon and others")}">
      <i style="background:${TI.css(TI.lineageColor(l))}"></i>${l} <span class="muted">${TI.num(counts[l] || 0)}</span></span>`).join("")}</div>
      <div class="muted" style="margin-top:4px">Grouped by company history: Siemens Gamesa includes Bonus; NEG Micon includes Micon and Nordtank.</div>`;
  } else {
    const stops = [0, 0.25, 0.5, 0.75, 1].map(x => c.fmt(c.min + x * (c.max - c.min)));
    $("legend").innerHTML = `<div class="ramp" style="background:linear-gradient(90deg,${RAMP.join(",")})"></div>
      <div class="ramp-labels">${stops.map(s => `<span>${s}</span>`).join("")}</div>`;
  }
}

function setupControls() {
  const f = state.filter;
  const lin = $("f-lineage");
  for (const l of [...TI.LINEAGES, "Other"]) {
    const b = document.createElement("button");
    b.className = "chip"; b.setAttribute("aria-pressed", "true");
    b.innerHTML = `<i style="background:${TI.css(TI.lineageColor(l))}"></i>${l}`;
    b.title = TI.LINEAGE_NOTE[l] || "All other manufacturers";
    b.onclick = () => { f.lineages.has(l) ? f.lineages.delete(l) : f.lineages.add(l); b.setAttribute("aria-pressed", f.lineages.has(l)); changed(); };
    lin.appendChild(b);
  }
  const place = $("f-place");
  for (const [k, label] of [["all", "On- and offshore"], ["onshore", "Onshore"], ["offshore", "Offshore"]]) {
    const b = document.createElement("button");
    b.className = "chip"; b.textContent = label; b.setAttribute("aria-pressed", k === f.place);
    b.onclick = () => { f.place = k; place.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", c === b)); changed(); };
    place.appendChild(b);
  }
  const y0 = $("y0"), y1 = $("y1");
  for (const el of [y0, y1]) { el.min = FIRST_YEAR; el.max = NOW_YEAR; el.step = 1; }
  y0.value = f.y0; y1.value = f.y1;
  const years = () => {
    if (+y0.value > +y1.value) [y0.value, y1.value] = [y1.value, y0.value];
    f.y0 = +y0.value; f.y1 = +y1.value; $("o-year").textContent = `${f.y0}–${f.y1}`; changed();
  };
  y0.oninput = y1.oninput = years; $("o-year").textContent = `${f.y0}–${f.y1}`;
  const kw = $("kw");
  kw.oninput = () => { f.kwMin = KW_STEPS[+kw.value]; $("o-kw").textContent = f.kwMin ? TI.power(f.kwMin) : "any"; changed(); };
  $("o-kw").textContent = "any";
  const col = $("colour");
  for (const [k, v] of Object.entries(COLOUR_MODES)) {
    const b = document.createElement("button");
    b.className = "chip"; b.textContent = v.label; b.setAttribute("aria-pressed", k === state.colour);
    b.onclick = () => { state.colour = k; col.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", c === b)); drawLegend(); render(); };
    col.appendChild(b);
  }
  drawLegend();

  // map buttons
  const map = state.map;
  $("b-3d").onclick = () => {
    const tilted = map.getPitch() > 10;
    map.easeTo({ pitch: tilted ? 0 : 60, zoom: tilted ? map.getZoom() : Math.max(map.getZoom(), 13), duration: 1200 });
  };
  map.on("pitchend", () => $("b-3d").setAttribute("aria-pressed", map.getPitch() > 10));
  $("b-rep").onclick = () => {
    state.showReports = !state.showReports;
    $("b-rep").setAttribute("aria-pressed", state.showReports); render();
  };
  $("b-wind").onclick = () => {
    state.particles.enabled = !state.particles.enabled;
    $("b-wind").setAttribute("aria-pressed", state.particles.enabled);
  };
}

function changed() {
  state.filterVersion++;
  render(); refreshOverview(); syncUrl();
}
function resetFilter() {
  const f = state.filter;
  f.lineages = new Set([...TI.LINEAGES, "Other"]); f.place = "all"; f.y0 = FIRST_YEAR; f.y1 = NOW_YEAR; f.kwMin = 0;
  $("f-lineage").querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", "true"));
  $("f-place").querySelectorAll(".chip").forEach((c, k) => c.setAttribute("aria-pressed", k === 0));
  $("y0").value = FIRST_YEAR; $("y1").value = NOW_YEAR; $("o-year").textContent = `${FIRST_YEAR}–${NOW_YEAR}`;
  $("kw").value = 0; $("o-kw").textContent = "any";
  changed();
}

// ---------------------------------------------------------------- search
const norm = s => String(s).toLowerCase().replace(/[\s\-–/.,]+/g, "");

function buildIndex() {
  const { TY, T, F } = state;
  const idx = [];
  for (const ty of TY.types) if (ty.known) idx.push({
    kind: ty.n ? "Type" : "Type (removed)", label: ty.name,
    sub: `${ty.brands.join(" / ")} · ${TI.power(ty.kw)} · Ø ${TI.num(ty.rotor)} m · ${ty.n ? `${TI.num(ty.n)} in DK` : `${TI.num(ty.n_removed)} removed`}`,
    keys: [ty.name, ...ty.register_names, `${ty.brand} ${ty.name}`, ...ty.brands, ty.lineage].map(norm),
    weight: ty.n, go: () => focusType(ty),
  });
  const byMuni = new Map(), byFarm = new Map();
  for (const d of T) {
    const f = F.farm[d.i]; if (f >= 0 && d.offshore) { if (!byFarm.has(f)) byFarm.set(f, []); byFarm.get(f).push(d); }
    if (d.gone) continue;
    const m = F.muni[d.i]; if (m >= 0) { if (!byMuni.has(m)) byMuni.set(m, []); byMuni.get(m).push(d); }
  }
  for (const [m, ds] of byMuni) idx.push({ kind: "Municipality", label: F.munis[m], sub: `${TI.num(ds.length)} turbines · ${TI.num(ds.reduce((s, d) => s + d.kw, 0) / 1000)} MW`,
    keys: [norm(F.munis[m])], weight: ds.length, go: () => flyToSet(ds) });
  for (const [f, all] of byFarm) {
    const ds = all.filter(d => !d.gone);
    if (ds.length) idx.push({ kind: "Offshore farm", label: F.farms[f], sub: `${TI.num(ds.length)} × ${ds[0].ty.name} · ${TI.num(ds.reduce((s, d) => s + d.kw, 0) / 1000)} MW`,
      keys: [norm(F.farms[f])], weight: 1e4, go: () => flyToSet(ds, 12) });
    else {
      const y0 = Math.min(...all.map(d => d.year)), y1 = Math.max(...all.map(d => +d.removed.slice(0, 4)));
      idx.push({ kind: "Removed farm", label: F.farms[f], sub: `${TI.num(all.length)} × ${all[0].ty.name} · ${y0}–${y1}`,
        keys: [norm(F.farms[f])], weight: 1e4, go: () => { setYear(y1 - 1); flyToSet(all, 13); } });
    }
  }
  for (const ev of state.E.events) idx.push({ kind: "Report", label: ev.title, sub: `${EV.fmtSpan(ev)} · ${ev.place}`,
    keys: EV.searchWords(ev).map(norm), weight: 50,
    go: () => { const s = state.evSites.find(x => x.events.includes(ev)); if (s) showSite(s, { fly: true }); } });
  state.index = idx;
}

export function search(q) {
  const n = norm(q);
  if (!n) return [];
  const out = [];
  for (const e of state.index) {
    let score = 0;
    for (const k of e.keys) { if (k.startsWith(n)) score = Math.max(score, 3); else if (k.includes(n)) score = Math.max(score, 1); }
    if (score) out.push({ e, score: score * 1e6 + e.weight });
  }
  out.sort((a, b) => b.score - a.score);
  const res = out.slice(0, 10).map(o => o.e);
  const digits = q.replace(/\s/g, "");
  if (/^\d{4,}$/.test(digits)) {
    for (const d of state.T) if (d.gsrn.includes(digits) && res.length < 14)
      res.push({ kind: d.gone ? "Removed turbine" : "Turbine", label: `GSRN ${d.gsrn}`,
        sub: `${d.ty.name} · ${state.F.munis[state.F.muni[d.i]] ?? "offshore"}${d.gone ? ` · ${d.year}–${d.removed.slice(0, 4)}` : ""}`,
        go: () => selectTurbine(d.i, { fly: true }) });
  }
  return res;
}

function setupSearch() {
  const q = $("q"), box = $("results");
  let res = [], cur = -1;
  const show = () => {
    res = search(q.value); cur = -1;
    box.innerHTML = res.length ? res.map((r, k) => `<div class="res" role="option" data-k="${k}"><div>${TI.esc(r.label)}</div><div class="k">${r.kind}</div><div class="s">${TI.esc(r.sub)}</div></div>`).join("")
      : q.value.trim() ? `<div class="res"><div class="muted">No match</div></div>` : "";
    box.classList.toggle("show", !!q.value.trim());
    box.querySelectorAll(".res[data-k]").forEach(el => el.onmousedown = ev => { ev.preventDefault(); pick(+el.dataset.k); });
  };
  const pick = k => { const r = res[k]; if (!r) return; box.classList.remove("show"); q.blur(); r.go(); };
  q.oninput = show;
  q.onfocus = () => q.value && show();
  q.onblur = () => box.classList.remove("show");
  q.onkeydown = e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); cur = Math.max(0, Math.min(res.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
      box.querySelectorAll(".res").forEach((el, k) => el.setAttribute("aria-selected", k === cur));
    } else if (e.key === "Enter") pick(Math.max(cur, 0));
    else if (e.key === "Escape") { box.classList.remove("show"); q.blur(); }
  };
}

function flyToSet(ds, maxZoom = 13) {
  const lons = ds.map(d => d.pos[0]), lats = ds.map(d => d.pos[1]);
  state.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 60, maxZoom, duration: 1200 });
}

// ---------------------------------------------------------------- details
function focusType(ty) {
  state.typeFocus = ty;
  state.selected = null;
  changed();
  if (ty && !ty.n && !state.ghosts) { state.ghosts = true; timeChanged(); }
  if (ty) { const ds = state.T.filter(d => d.ty === ty && (exists(d) || ghost(d))); if (ds.length) flyToSet(ds, 12); showType(ty); }
  else closeDetail();
}

function selectTurbine(i, { fly = false } = {}) {
  state.selected = i; state.site = null;
  const d = state.T[i];
  if (!exists(d) && !ghost(d)) {
    if (d.gone && (state.year == null || d.removed <= yearEnd(state.year))) { state.ghosts = true; timeChanged(); }
    else setYear(null);           // selected a turbine connected after the year shown: back to now
  }
  if (fly) state.map.flyTo({ center: d.pos, zoom: Math.max(state.map.getZoom(), 15), pitch: 60, duration: 1800 });
  render(); syncUrl();
  showTurbine(i);
}

function dropViewer() { if (state.viewer) { state.viewer.destroy(); state.viewer = null; } }

function closeDetail() {
  state.selected = null; state.site = null;
  dropViewer();
  $("detail").hidden = true; $("overview").hidden = false;
  render(); syncUrl();
}

function viewerBlock(ty) {
  const pop = state.TY.types.filter(t => t.known && t.n > 0 && t !== ty).sort((a, b) => b.n - a.n).slice(0, 40).sort((a, b) => a.rotor - b.rotor);
  const opts = pop.map(t => `<option value="${TI.esc(t.id)}"${state.compare === t ? " selected" : ""}>${TI.esc(t.name)} (Ø ${TI.num(t.rotor)} m)</option>`).join("");
  return `<div class="viewer" id="viewer"></div>
    <div class="viewer-cap"><span>Drag to rotate · scroll to zoom · orange figure 1.8 m</span>
      <label>Compare <select id="cmp"><option value="">none</option>${opts}</select></label></div>`;
}

/** How the rotor speed shown is derived (tooltip). */
function rpmNote(d) {
  const t = d.ty, sp = d.spec;
  const regime = sp.fixedSpeed ? "fixed-speed machine: one speed whenever it produces" : "variable speed: tip-speed ratio 8 up to rated speed";
  const data = t.rpm_max ? `rated ${TI.num(t.rpm_max, 1)} rpm from the spec sheet` : "rated speed from a typical blade-tip speed";
  return `Approximate: ${regime}; ${data}; stopped below ${TI.num(sp.cutIn ?? 3, 1)} and above ${TI.num(sp.cutOut ?? 25, 1)} m/s.`;
}

function mountViewer(main) {
  if (!state.viewer) state.viewer = new TurbineViewer($("viewer"));
  const items = [main];
  const c = state.compare;
  if (c) items.push({ D: c.rotor, hub: c.hub[1], style: c.style, offshore: c.n_offshore > c.n / 2, label: c.name, wind: main.wind,
    spec: speedSpec(c, c.n_offshore > c.n / 2) });
  state.viewer.set(items);
  $("cmp").onchange = e => { state.compare = state.TY.types.find(t => t.id === e.target.value) || null; mountViewer(main); };
}

function showType(ty) {
  dropViewer();
  $("overview").hidden = true; const el = $("detail"); el.hidden = false;
  el.innerHTML = `<button class="back" id="back">← All turbines</button>
    <h2 class="d-title">${TI.esc(ty.name)}</h2>
    <div class="d-sub">${TI.esc(ty.brands.join(" / "))} · ${TI.power(ty.kw)} · rotor Ø ${TI.num(ty.rotor, 1)} m · ${ty.n ? `${TI.num(ty.n)} in Denmark` : "none operating today"}${ty.n_removed ? ` · ${TI.num(ty.n_removed)} removed` : ""}</div>
    ${ty.historic ? `<div class="muted" style="margin:4px 0">Only removed turbines are of this type. Its name and data come from the register; no datasheet links have been checked.</div>` : ""}
    ${viewerBlock(ty)}
    <h2>Type</h2>${TI.typeFacts(ty)}
    <h2>Links</h2>${TI.typeLinks(ty, state.TY.sources)}
    ${typeReports(ty)}
    <h2>Power curve</h2>${TI.powerCurveSvg(state.TY.wind_speed, state.TY.curves[ty.curve], ty.kw)}${TI.curveSource(ty, state.TY.sources)}
    <div class="d-actions"><a class="ctl" href="types.html#${encodeURIComponent(ty.id)}">Open in catalogue</a></div>`;
  $("panel").scrollTop = 0;
  $("back").onclick = () => focusType(null);
  wireReports(el);
  mountViewer({ D: ty.rotor, hub: ty.hub[1], style: ty.style, offshore: ty.n_offshore > ty.n / 2, label: `${ty.name} (median hub)`, wind: null,
    spec: speedSpec(ty, ty.n_offshore > ty.n / 2) });
}

/** Reports tied to turbines of this type (single turbines or groups; farm-wide works are included). */
function typeReports(ty) {
  const evs = state.E.events.filter(ev => ev.turbines.some(t => t.ty === ty));
  if (!evs.length) return "";
  return `<h2>Reports involving this type <span class="h2-note">${evs.length}</span></h2>
    <div class="muted" style="margin-bottom:6px">Reports about turbines of this type in Denmark. One report is not evidence of a fault of the type.</div>
    ${evs.map(ev => `<div data-go-site="${TI.esc(ev.id)}" class="ev-link">${EV.card(ev, { compact: true })}</div>`).join("")}`;
}

function showTurbine(i, { keepViewer = false } = {}) {
  const d = state.T[i], ty = d.ty, F = state.F, el = $("detail");
  const flags = F.flags[i] || "";
  const star = (f, why) => flags.includes(f) ? `<sup class="est" title="${TI.esc(why)}">*</sup>` : "";
  const conn = F.connected[i] ? new Date(F.connected[i] + "T00:00") : null;
  const gone = d.removed ? new Date(d.removed + "T00:00") : null;
  const yrs = (a, b) => Math.floor((b - a) / (365.25 * 864e5));
  const age = conn ? yrs(conn, gone || Date.now()) : null;
  const fmt = x => x.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const farm = F.farm[i] >= 0 && d.offshore ? F.farms[F.farm[i]] : null;
  // the farm as it stands (removed turbine: the farm's removed turbines)
  const farmSet = farm ? state.T.filter(x => F.farm[x.i] === F.farm[i] && x.offshore && x.gone === d.gone) : null;
  const muni = F.muni[i] >= 0 ? F.munis[F.muni[i]] : null;
  const regName = [F.maker[i], F.model[i]].filter(Boolean).join(" · ");
  const live = d.v != null ? `<div class="live">
      <div class="tile"><div class="lbl" title="Open-Meteo forecast at the nearest of 100 weather sites, interpolated to hub height between the 10, 80, 120 and 180 m model levels">Modelled hub wind</div><div class="val">${d.v.toFixed(1)}<small>m/s</small></div></div>
      <div class="tile"><div class="lbl">Wind from</div><div class="val">${Math.round(d.yaw)}°<small>${COMPASS_SHORT[Math.round(d.yaw / 45) % 8]}</small></div></div>
      <div class="tile"><div class="lbl" title="${TI.esc(rpmNote(d))}">Rotor, approx.</div><div class="val">${d.rpm.toFixed(0)}<small>rpm</small></div></div>
    </div>` : "";
  const rows = [
    ["Connected", conn ? `${fmt(conn)}${gone ? "" : ` <span class="muted">(${age} years ago)</span>`}` : "–"],
    ...(gone ? [["Removed", `${fmt(gone)} <span class="muted">(de-registered after ${age} years)</span>`]] : []),
    ["Hub height", `${TI.num(d.hub, 1)} m${star("h", "Missing or implausible in the register: estimated from turbines of the same model and size")} <span class="muted">(tip ${TI.num(d.hub + d.D / 2)} m)</span>`],
    ["Rotor diameter", `${TI.num(d.D, 1)} m${star("r", "Missing or implausible in the register: estimated from turbines of the same model and size")}`],
    ["Rated power", `${TI.power(d.kw)}${star("k", "Missing in the register: estimated from the best month of production")}`],
    ["Location", `${TI.esc(farm || muni || "–")}${d.offshore ? " (offshore)" : ""} · ${F.area[i]}${star("c", "Register coordinates were outside Denmark: placed at the municipality's median position")}
      <div class="muted">${d.pos[1].toFixed(5)}° N, ${d.pos[0].toFixed(5)}° E</div>`],
    ...(F.parcel[i] ? [["Cadastral district", `${TI.esc(F.parcel[i])} <span class="muted">(register)</span>`]] : []),
    ...(F.park[i] ? [["Park ID", `<span class="mono">${TI.esc(F.park[i])}</span>`]] : []),
    ["Register entry", `<span class="muted">${TI.esc(regName || "–")}</span>`],
    ["GSRN", `<span class="mono">${TI.esc(d.gsrn)}</span>`],
  ];
  const html = `<button class="back" id="back">← ${state.typeFocus ? TI.esc(state.typeFocus.name) : "All turbines"}</button>
    <h2 class="d-title">${TI.esc(ty.known ? ty.name : regName || "Unknown type")}${gone ? ` <span class="gone-badge">removed ${gone.getFullYear()}</span>` : ""}</h2>
    <div class="d-sub">${TI.esc(ty.brands.join(" / "))} · ${TI.power(d.kw)} · ${farm ? `${TI.esc(farm)} (${farmSet.length} turbines, ${TI.num(farmSet.reduce((s, x) => s + x.kw, 0) / 1000)} MW)` : TI.esc(muni || "")}</div>
    ${viewerBlock(ty)}
    ${live}
    <h2>This turbine</h2><table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>
    ${reportsBlock(d, farm, muni)}
    <h2>Production <span class="h2-note">${gone ? "per year, from the register" : "measured, from the register"}</span></h2><div id="prod" class="prod"><div class="muted">Loading…</div></div>
    ${ty.known ? `<h2>Type: ${TI.esc(ty.name)}</h2>${TI.typeFacts(ty)}
    <div class="d-actions"><button class="ctl" id="all-type">${ty.n ? `Show all ${TI.num(ty.n)} on the map` : `Show all ${TI.num(ty.n_removed)} (removed)`}</button><a class="ctl" href="types.html#${encodeURIComponent(ty.id)}">Open in catalogue</a></div>
    <h2>Links</h2>${TI.typeLinks(ty, state.TY.sources)}` : `<div class="muted" style="margin-top:8px">The register gives no usable model or rotor diameter for this turbine, so it is not assigned to a type.</div>`}
    <h2>Power curve</h2>${TI.powerCurveSvg(state.TY.wind_speed, state.TY.curves[ty.curve], d.kw, d.v)}${TI.curveSource(ty, state.TY.sources)}
    <div class="foot">Turbine data: <a href="${state.TY.sources.register}" target="_blank" rel="noopener">Danish Energy Agency turbine register</a>${gone && d.removed < "2023" ? " (historical file, turbines de-registered before 2023)" : ""}${flags.replace("c", "") ? `. <sup class="est">*</sup> estimated, not in the register` : ""}.</div>`;
  $("overview").hidden = true; el.hidden = false;
  if (keepViewer && state.viewer) {
    // keep the WebGL viewer (and its camera); replace everything around it
    const scroll = $("panel").scrollTop, v = $("viewer");
    v.remove(); el.innerHTML = html; $("viewer").replaceWith(v);
    $("panel").scrollTop = scroll;
  } else {
    dropViewer(); el.innerHTML = html; $("panel").scrollTop = 0;
  }
  $("back").onclick = () => {
    if (state.typeFocus) { state.selected = null; render(); syncUrl(); showType(state.typeFocus); } else closeDetail();
  };
  $("all-type")?.addEventListener("click", () => focusType(ty));
  wireReports(el);
  mountViewer({ D: d.D, hub: d.hub, style: ty.style, offshore: d.offshore, label: "This turbine", wind: d.gone ? 0 : d.v, spec: d.spec });
  if (d.gone) {
    const b = yearlyBlock(F.prodY[d.gsrn], d, EV.forTurbine(state.E, d.gsrn, d.pos), Math.min($("prod").clientWidth || 384, 420));
    $("prod").innerHTML = b.html; b.attach($("prod"));
    return;
  }
  production().then(P => {
    if (state.selected !== i || !$("prod")) return;
    const evs = EV.forTurbine(state.E, d.gsrn, d.pos);
    const b = productionBlock(P, state.refCf, d, F.park[i], evs, Math.min($("prod").clientWidth || 384, 420));
    $("prod").innerHTML = b.html; b.attach($("prod"));
  }).catch(e => { if ($("prod")) $("prod").innerHTML = `<div class="muted">Production data unavailable (${TI.esc(e.message)}).</div>`; });
}

/** "Damage, repairs and maintenance" for one turbine: linked reports, nearby reports, news search. */
function reportsBlock(d, farm, muni) {
  const F = state.F, list = EV.forTurbine(state.E, d.gsrn, d.pos);
  const own = list.filter(x => x.rel !== "nearby"), near = list.filter(x => x.rel === "nearby");
  const links = EV.newsLinks({ farm, offshore: d.offshore, parcel: F.parcel[d.i], muni })
    .map(l => `<a href="${TI.esc(l.url)}" target="_blank" rel="noopener">${l.label}</a>`).join(" · ");
  const empty = !own.length ? `<div class="ev-empty">No report about this turbine${farm ? " or its farm" : ""} in the curated collection.
    That does not mean nothing happened: most repairs never make the news.</div>` : "";
  return `<h2>Damage, repairs, maintenance <span class="h2-note">${own.length ? `${own.length} report${own.length > 1 ? "s" : ""}` : ""}</span></h2>
    ${empty}${own.map(x => EV.card(x.ev, { rel: x.rel })).join("")}
    ${near.length ? `<h3 class="ev-sub">Reported nearby, turbine not identified</h3>${near.map(x => EV.card(x.ev, { rel: x.rel, km: x.km })).join("")}` : ""}
    <div class="ev-search">Search the news for more: ${links}<div class="muted">Hits are not checked: see whether they are about this turbine.</div></div>
    <div class="muted ev-foot"><a href="reports.html">All ${state.E.events.length} reports and how they were collected →</a></div>`;
}

/** Turbine links inside report cards. */
function wireReports(root) {
  root.querySelectorAll("[data-go-turbine]").forEach(b => b.onclick = () => selectTurbine(+b.dataset.goTurbine, { fly: true }));
  root.querySelectorAll("[data-go-site]").forEach(b => b.onclick = () => {
    const s = state.evSites.find(x => x.events.some(e => e.id === b.dataset.goSite)); if (s) showSite(s, { fly: true });
  });
}

/** Turbines a report is tied to, as buttons (only those still in the register can be opened). */
function turbineButtons(ev) {
  const active = ev.turbines, gone = ev.gsrn.length - active.length;   // gone: not in either register file
  if (!ev.gsrn.length) return "";
  const head = EV.linkText(ev);
  const btns = active.length <= 12 ? active.map(t => `<button class="chip" data-go-turbine="${t.i}" title="GSRN ${t.gsrn}">${TI.esc(t.ty.known ? t.ty.name : "turbine")} · ${t.year ?? ""}${t.gone ? `–${t.removed.slice(0, 4)}` : ""}</button>`).join("") : "";
  return `<div class="ev-turbines"><div class="muted">${head}${gone ? ` · ${gone} no longer in the register` : ""}</div>${btns ? `<div class="chips">${btns}</div>` : ""}</div>`;
}

/** Panel for one place with reports (offshore farm or site). */
function showSite(site, { fly = false } = {}) {
  dropViewer();
  state.selected = null; state.site = site;
  $("overview").hidden = true; const el = $("detail"); el.hidden = false;
  const evs = [...site.events].sort((a, b) => b.date.localeCompare(a.date));
  const kinds = EV.KIND_ORDER.map(k => [k, evs.filter(e => e.kind === k).length]).filter(([, n]) => n);
  el.innerHTML = `<button class="back" id="back">← All turbines</button>
    <h2 class="d-title">${TI.esc(site.place)}</h2>
    <div class="d-sub">${evs.length} report${evs.length > 1 ? "s" : ""}: ${kinds.map(([k, n]) => `${n} ${EV.KINDS[k].short.toLowerCase()}`).join(", ")}</div>
    ${evs.map(ev => EV.card(ev, { extra: turbineButtons(ev) })).join("")}
    <div class="muted ev-foot"><a href="reports.html">All reports and how they were collected →</a></div>`;
  $("panel").scrollTop = 0;
  $("back").onclick = closeDetail;
  wireReports(el);
  const ts = evs.flatMap(e => e.turbines);
  if (fly) ts.length ? flyToSet([...new Set(ts)], 14) : state.map.flyTo({ center: site.pos, zoom: 12, duration: 1200 });
  render(); syncUrl();
}

function syncUrl() {
  const q = new URLSearchParams();
  if (state.year != null) q.set("year", state.year);
  if (state.ghosts) q.set("removed", "1");
  if (state.selected != null) q.set("turbine", state.T[state.selected].gsrn);
  else if (state.site) q.set("event", state.site.events[0].id);
  else if (state.typeFocus) q.set("type", state.typeFocus.id);
  history.replaceState(null, "", q.toString() ? `?${q}` : location.pathname);
}

// ---------------------------------------------------------------- main
/** Resolves when the map has loaded. If the basemap tiles cannot be loaded, switch to a plain background so the
 *  turbines still show (the tiles are only context). */
function mapReady(map) {
  return new Promise(res => {
    let done = false;
    const finish = () => { if (!done) { done = true; res(); } };
    map.once("load", finish);
    const fail = () => {
      if (done || map.loaded()) return;
      map.setStyle(fallbackStyle());
      map.once("styledata", finish);
      showError("The basemap could not be loaded; turbines are shown on a plain background.");
    };
    map.once("error", e => { if (!map.isStyleLoaded()) fail(e); });
    setTimeout(fail, 15000);
  });
}

async function main() {
  Object.assign(state, await load());
  state.shown = state.T.filter(d => !d.gone); state.ghostList = []; state.evSitesShown = state.evSites;   // until setupTime
  const map = state.map = makeMap();
  await mapReady(map);
  // follow the visitor's light / dark setting
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => map.setStyle(basemapStyle()));
  state.overlay = new MapboxOverlay({
    interleaved: false, effects: [lighting], layers: [],
    getTooltip: ({ object: d }) => d && d.events ? {
      html: `<b>${TI.esc(d.place)}</b><br>${d.events.slice(0, 4).map(e => `${EV.fmtDate(e.date)}: ${TI.esc(e.title)}`).join("<br>")}${d.events.length > 4 ? `<br>+ ${d.events.length - 4} more` : ""}`,
      style: { ...tipStyle(), maxWidth: "300px" },
    } : d && d.ty ? {
      html: `<b>${TI.esc(d.ty.known ? d.ty.name : "Unknown type")}</b><br>${TI.esc(d.ty.brand)} · ${TI.power(d.kw)} · hub ${TI.num(d.hub)} m${d.year ? ` · ${d.year}` : ""}`,
      style: tipStyle(),
    } : null,
    onClick: info => { if (info.object?.events) showSite(state.evSites.find(s => s.pos === info.object.pos)); else if (info.object?.ty) selectTurbine(info.object.i); },
  });
  map.addControl(state.overlay);
  state.particles = new WindParticles(map, { count: 2200 });
  $("loading").remove();
  if (state.HIST.register_date) $("reg-date").textContent = new Date(state.HIST.register_date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  setupControls(); setupSearch(); buildIndex();
  const q0 = new URLSearchParams(location.search);
  setupTime(q0.has("year") ? +q0.get("year") : null, q0.get("removed") === "1");
  animate();
  const hint = () => { $("zoom-hint").style.opacity = map.getZoom() >= Z3D ? 0 : 1; };
  map.on("moveend", () => { updateVisible(); render(); hint(); });
  let zr = 0;
  map.on("zoom", () => { const b = Math.round(map.getZoom() * 4); if (b !== zr) { zr = b; render(); } });
  hint();
  loadWind();
  setInterval(() => state.wx && applyWind(), 10 * 60e3);
  setInterval(() => loadWind(), 60 * 60e3);
  window.__app = state;   // for debugging / headless tests

  // deep links: ?turbine=<GSRN>  ?type=<type id>  ?event=<id>  (?year=<YYYY>, ?removed=1 handled above)
  const q = q0;
  if (q.has("turbine")) {
    const d = state.T.find(x => x.gsrn === q.get("turbine"));
    if (d) { map.jumpTo({ center: d.pos, zoom: 15.5, pitch: 62, bearing: -25 }); updateVisible(); selectTurbine(d.i); }
    else showError(`Unknown turbine: ${q.get("turbine")}`);
  } else if (q.has("event")) {
    const s = state.evSites.find(x => x.events.some(e => e.id === q.get("event")));
    if (s) { map.jumpTo({ center: s.pos, zoom: 11 }); updateVisible(); showSite(s, { fly: true }); }
    else showError(`Unknown report: ${q.get("event")}`);
  } else if (q.has("type")) {
    const ty = state.TY.types.find(t => t.id === q.get("type"));
    if (ty) focusType(ty); else showError(`Unknown type: ${q.get("type")}`);
  }
}

main().catch(e => showError(e.stack || e.message));
