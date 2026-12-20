// Modelled wind for the map: hub-height wind speed and direction for every turbine, plus a coarse field over the
// sea for the wind particles. Only used to animate the 3D rotors and show the wind.
//
// The browser loads data/wind.json from this site. A scheduled GitHub Action (.github/workflows/pages.yml,
// tools/denmark_wind.py) fetches it from Open-Meteo (best-match model, CC BY 4.0) and publishes it with the site,
// so visitors make no request to Open-Meteo themselves.

/** Levels (m above ground) published in wind.json for the weather sites. */
export const LEVELS = [10, 80, 120, 180];
/** A snapshot older than this (its last hour) counts as stale: rotors idle instead of showing old wind. */
export const STALE_H = 6;

/** Load data/wind.json. Returns null if it is missing. */
export async function loadSnapshot(url = "data/wind.json") {
  const r = await fetch(url, { cache: "no-cache" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`wind.json: HTTP ${r.status}`);
  return r.json();
}

/** True if the snapshot no longer covers the time t (ms) within STALE_H hours. */
export function isStale(snap, t = Date.now()) {
  const T = snap?.sites?.times;
  return !T?.length || t > T[T.length - 1] + STALE_H * 3600e3 || t < T[0] - 3600e3;
}

/** Linear interpolation in time of every variable at time t. */
export function at(wx, t) {
  const T = wx.times;
  let i = T.findIndex(x => x > t) - 1;
  if (i < 0) i = t < T[0] ? 0 : T.length - 2;
  if (T.length === 1) i = 0;
  const j = Math.min(i + 1, T.length - 1);
  const f = j === i ? 0 : Math.min(Math.max((t - T[i]) / (T[j] - T[i]), 0), 1);
  const out = {};
  for (const [k, rows] of Object.entries(wx)) {
    if (k === "times") continue;
    out[k] = rows[i].map((a, n) => {
      const b = rows[j][n];
      if (a == null || b == null) return a ?? b;
      if (k.startsWith("wind_direction")) {       // interpolate angles the short way round
        const d = ((b - a + 540) % 360) - 180;
        return (a + d * f + 360) % 360;
      }
      return a + (b - a) * f;
    });
  }
  return out;
}

/** Hub-height wind from the model levels: a power law between the two levels that bracket the hub height
 *  (shear exponent of that segment, clamped to [-0.2, 0.6]); below the lowest and above the highest level the
 *  nearest segment's exponent is extended. speeds: {height: m/s or null}. */
export function hubWind(speeds, hub) {
  const lv = Object.keys(speeds).map(Number).filter(z => speeds[z] != null && speeds[z] > 0).sort((a, b) => a - b);
  if (!lv.length) return null;
  if (lv.length === 1) return speeds[lv[0]] * (hub / lv[0]) ** 0.14;
  let k = lv.findIndex(z => z >= hub);
  if (k <= 0) k = k === 0 ? 1 : lv.length - 1;     // below the lowest level: first segment; above: last segment
  const z0 = lv[k - 1], z1 = lv[k], v0 = speeds[z0], v1 = speeds[z1];
  const alpha = Math.min(Math.max(Math.log(v1 / v0) / Math.log(z1 / z0), -0.2), 0.6);
  return v0 * (hub / z0) ** alpha;
}

/** Speeds at the published levels for weather site k from an interpolated snapshot row set w. */
export function levelSpeeds(w, k) {
  const s = {};
  for (const z of LEVELS) s[z] = w[`wind_speed_${z}m`]?.[k] ?? null;
  return s;
}

/** Sea points (0.5° x 0.75° grid away from the turbine sites) for the particle field. Also used by
 *  tools/denmark_wind.py: keep the two in step. */
export function seaPoints(sites) {
  const pts = [];
  for (let lat = 54.0; lat <= 58.01; lat += 0.5)
    for (let lon = 6.8; lon <= 15.8; lon += 0.75) {
      const near = sites.lat.some((la, i) => Math.hypot(la - lat, (sites.lon[i] - lon) * 0.56) < 0.25);
      if (!near) pts.push({ lat, lon });
    }
  return pts;
}
