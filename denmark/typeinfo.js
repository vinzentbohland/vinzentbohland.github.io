// Shared rendering of type information (map side panel and type catalogue).

export const esc = x => String(x ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
export const num = (v, d = 0) => v == null || Number.isNaN(v) ? "–" : Number(v).toLocaleString("en", { maximumFractionDigits: d, minimumFractionDigits: 0 });
export const power = kw => kw >= 1000 ? `${num(kw / 1000, 2)} MW` : `${num(kw)} kW`;

// Map colours: three lineages (scatter: only three categorical slots stay distinguishable) + grey.
export const LINEAGES = ["Vestas", "Siemens Gamesa", "NEG Micon"];
export const LINEAGE_NOTE = {
  "Vestas": "incl. MHI Vestas",
  "Siemens Gamesa": "incl. Siemens and Bonus",
  "NEG Micon": "incl. Micon and Nordtank",
};
export const LINEAGE_COLOR = { "Vestas": [51, 140, 237], "Siemens Gamesa": [231, 102, 36], "NEG Micon": [0, 168, 136] };
export const OTHER_COLOR = [138, 143, 148];
export const lineageColor = l => LINEAGE_COLOR[l] || OTHER_COLOR;
export const css = c => `rgb(${c.join(",")})`;

const LINK_KIND = { datasheet: "Datasheet", product: "Manufacturer", spec: "Specs" };

export function typeLinks(ty, sources) {
  const items = ty.links.map(l => `<li><span class="lk">${LINK_KIND[l.kind] || l.kind}</span>
    <a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label || host(l.url))}</a></li>`);
  const lib = ty.curve_info.kind === "library" ? ty.curve_info.urls.map(u => `<li><span class="lk">Power curve</span>
    <a href="${esc(u)}" target="_blank" rel="noopener">${esc(host(u))}</a> <span class="muted">(${esc(ty.curve_info.type)})</span></li>`) : [];
  const all = [...items, ...lib];
  return all.length ? `<ul class="links">${all.join("")}</ul>`
    : `<div class="muted">No datasheet or spec page found for this type.</div>`;
}

export function typeFacts(ty) {
  const rows = [
    ["Manufacturer", `${esc(ty.brands.join(" / "))}${ty.lineage !== ty.brand ? ` <span class="muted">(${esc(ty.lineage)} lineage)</span>` : ""}`],
    ["Rated power", power(ty.kw)],
    ["Rotor diameter", `${num(ty.rotor, 1)} m <span class="muted">(${num(Math.PI * (ty.rotor / 2) ** 2)} m² swept)</span>`],
    ["Specific power", `${num(ty.kw * 1000 / (Math.PI * (ty.rotor / 2) ** 2))} W/m²`],
    ["Hub heights in DK", ty.hub[0] === ty.hub[2] ? `${num(ty.hub[0], 1)} m` : `${num(ty.hub[0], 1)}–${num(ty.hub[2], 1)} m <span class="muted">(median ${num(ty.hub[1], 1)})</span>`],
  ];
  if (ty.drivetrain) rows.push(["Drivetrain", esc(ty.drivetrain)]);
  if (ty.control) rows.push(["Power control", esc(ty.control)]);
  if (ty.speed) rows.push(["Rotor speed", esc(ty.speed)]);
  if (ty.generator) rows.push(["Generator", esc(ty.generator)]);
  if (ty.rpm_max) rows.push(["Max rotor speed", `${num(ty.rpm_max, 1)} rpm <span class="muted">(tip ${num(ty.rpm_max / 60 * Math.PI * ty.rotor)} m/s)</span>`]);
  if (ty.cut_in || ty.cut_out) rows.push(["Operating wind", [["cut-in", ty.cut_in], ["rated", ty.rated_wind], ["cut-out", ty.cut_out]]
    .filter(([, v]) => v).map(([k, v]) => `${k} ${num(v, 1)}`).join(" · ") + " m/s"]);
  rows.push(["In Denmark", `${num(ty.n)} turbines${ty.n_offshore ? ` (${num(ty.n_offshore)} offshore)` : ""}, ${num(ty.mw, 1)} MW
    <div class="muted">connected ${ty.first.slice(0, 4)}${ty.last.slice(0, 4) !== ty.first.slice(0, 4) ? `–${ty.last.slice(0, 4)}` : ""}</div>`]);
  if (ty.register_names.length) rows.push(["Register names", `<span class="muted">${esc(ty.register_names.slice(0, 8).join(" · "))}${ty.register_names.length > 8 ? " …" : ""}</span>`]);
  let html = `<table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>`;
  if (ty.notes) html += `<div class="muted" style="margin-top:6px">${esc(ty.notes)}</div>`;
  if (ty.facts_source && (ty.drivetrain || ty.control)) html += `<div class="muted" style="margin-top:4px">Drivetrain, control${ty.generator ? " and generator" : ""}: <a href="${esc(ty.facts_source)}" target="_blank" rel="noopener">${esc(host(ty.facts_source))}</a></div>`;
  if (ty.oper_source) html += `<div class="muted" style="margin-top:4px">Rotor speed and operating wind: <a href="${esc(ty.oper_source)}" target="_blank" rel="noopener">${esc(host(ty.oper_source))}</a></div>`;
  return html;
}

/** Power curve (fraction of rated) with an optional operating-point marker at hub wind v. */
export function powerCurveSvg(V, P, kw, v = null, W = 340) {
  const H = 150, m = { l: 34, r: 8, t: 10, b: 26 };
  const X = x => m.l + x / 30 * (W - m.l - m.r), Y = p => H - m.b - p * (H - m.t - m.b);
  const d = V.map((x, k) => `${k ? "L" : "M"}${X(x).toFixed(1)},${Y(P[k]).toFixed(1)}`).join("");
  let grid = "";
  for (const p of [0, 0.25, 0.5, 0.75, 1]) grid += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(p)}" y2="${Y(p)}" style="stroke:${p ? "var(--grid)" : "var(--axis)"}"/>
    <text x="${m.l - 4}" y="${Y(p) + 3}" text-anchor="end">${p * 100}%</text>`;
  for (const x of [0, 5, 10, 15, 20, 25, 30]) grid += `<text x="${X(x)}" y="${H - 12}" text-anchor="middle">${x}</text>`;
  let op = "";
  if (v != null) {
    const vv = Math.min(v, 30);
    let k = V.findIndex(x => x >= vv); if (k < 1) k = 1;
    const f = (vv - V[k - 1]) / (V[k] - V[k - 1]), p = P[k - 1] + (P[k] - P[k - 1]) * Math.min(Math.max(f, 0), 1);
    op = `<line x1="${X(vv)}" x2="${X(vv)}" y1="${m.t}" y2="${Y(0)}" stroke="var(--select)" stroke-opacity="0.4" stroke-dasharray="2 2"/>
      <circle cx="${X(vv)}" cy="${Y(p)}" r="5" fill="var(--select)" style="stroke:var(--surface-1)" stroke-width="2"/>`;
  }
  return `<svg class="pc-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Power curve">
    ${grid}<text x="${(m.l + W - m.r) / 2}" y="${H - 1}" text-anchor="middle">hub-height wind speed (m/s)</text>
    <path d="${d}" fill="none" style="stroke:var(--curve)" stroke-width="1.75" stroke-linejoin="round"/>${op}</svg>
    <div class="muted pp-cap">Output in % of rated power (${power(kw)}), sea-level air density.${v != null ? " Dot: where the current hub-height wind sits on the curve (before losses, wakes or curtailment)." : ""}</div>`;
}

export function curveSource(ty, sources) {
  const cv = ty.curve_info;
  const lib = `<a href="${sources.library}" target="_blank" rel="noopener">OEP wind turbine library</a>
    (via <a href="${sources.windpowerlib}" target="_blank" rel="noopener">windpowerlib</a>)`;
  const links = urls => urls.length ? urls.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(host(u))}</a>`).join(", ")
    : `<span class="muted">no source given in the library</span>`;
  if (cv.kind === "library") {
    return `<div class="pp-src"><b>Power curve:</b> manufacturer curve <b>${esc(cv.type)}</b> from the ${lib},
      matched by manufacturer, rated power (±10%) and rotor (±2 m). Original source: ${links(cv.urls)}.</div>`;
  }
  const parts = cv.parts.map(p => `<li><b>${esc(p.type)}</b> <span class="muted">${esc(p.manufacturer)}, ${p.sp} W/m², weight ${Math.round(p.weight * 100)}%</span> · ${links(p.urls)}</li>`).join("");
  return `<div class="pp-src"><b>Power curve:</b> no manufacturer curve for this type in the ${lib}, so it is <b>generic</b>,
    built for its specific power (${cv.sp} W/m²) from the ${cv.parts.length} library curves closest in specific power (shifted along
    the wind axis by (SP<sub>lib</sub>/SP)<sup>1/3</sup> and averaged). Tested on 67 library turbines it reproduces real curves to 1.6% of rated power
    (mean RMSE); details such as stall vs pitch control do not transfer.
    <details class="more-src"><summary>Curves it is built from</summary><ul>${parts}</ul></details></div>`;
}
