// Damage, repair and maintenance reports: shared by the map, the report log and the type catalogue.
// Data: data/events.json (pipeline/events.py, from data/events/events.toml). Every entry was read in its
// sources; how each is tied to register turbines is part of the data (link, link_note) and shown to the user.
import { esc, host } from "./typeinfo.js";

export const KINDS = {
  incident: { label: "Damage or failure", short: "Damage", color: [232, 80, 63] },
  repair: { label: "Repair or retrofit", short: "Repair", color: [227, 178, 60] },
  outage: { label: "Outage (grid or cable)", short: "Outage", color: [143, 134, 245] },
  maintenance: { label: "Maintenance, life extension", short: "Maintenance", color: [43, 179, 160] },
};
export const KIND_ORDER = ["incident", "repair", "outage", "maintenance"];   // also: marker colour priority
export const COMPONENTS = {
  blade: "Blade", rotor: "Rotor / hub", drivetrain: "Drivetrain", nacelle: "Nacelle", tower: "Tower",
  foundation: "Foundation", electrical: "Generator / electrical", yaw: "Yaw system", brake: "Brake / control",
  grid: "Grid connection", turbine: "Whole turbine",
};
export const CAUSE = {
  established: "established", reported: "as reported", preliminary: "preliminary", unknown: "unknown", none: "",
};
const ACCESS = { paywall: "paywall", partial: "mostly paywalled" };
const LANG = { da: "Danish", en: "English", de: "German", sv: "Swedish", nl: "Dutch" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Danish search words, so a search in either language finds a report
const DA = {
  fire: "brand", storm: "storm", "blade failure": "vingebrud", collapse: "væltet", runaway: "løbsk", gearbox: "gearkasse",
  brake: "bremse", bearing: "leje", "main bearing": "hovedleje", "main shaft": "hovedaksel", generator: "generator",
  "yaw gear": "krøjning", "yaw motor": "krøjemotor", transformer: "transformer", substation: "transformerstation",
  "export cable": "kabel", cable: "kabel", "leading edge": "forkant", erosion: "erosion", "blade throw": "vingekast",
  lightning: "lynnedslag", "life extension": "levetidsforlængelse", cracks: "revner", "rotor loss": "rotor",
  blade: "vinge", tower: "tårn", foundation: "fundament", nacelle: "nacelle", incident: "havari", repair: "reparation",
  maintenance: "vedligehold", outage: "nedbrud",
};
/** Words a report can be found by: title words, place, farm, tags, kind and component, in English and Danish. */
export function searchWords(ev) {
  const t = [...(ev.tags || []), ev.component, ev.kind, KINDS[ev.kind].short, COMPONENTS[ev.component]];
  return [ev.title, ev.place, ev.farm || "", ...ev.title.split(/[\s:,]+/), ...t, ...t.map(x => DA[x] || DA[String(x).toLowerCase()] || "")].filter(w => w && w.length > 2);
}

export const css = c => `rgb(${c.join(",")})`;

/** "2022-04-06" → "6 Apr 2022", "2022-04" → "Apr 2022", "2007" → "2007". */
export function fmtDate(d) {
  if (!d) return "";
  const [y, m, day] = d.split("-");
  return [day ? +day : null, m ? MONTHS[+m - 1] : null, y].filter(Boolean).join(" ");
}
export function fmtSpan(ev) {
  if (!ev.end) return fmtDate(ev.date);
  const a = fmtDate(ev.date), b = fmtDate(ev.end);
  return a === b ? a : `${a} – ${b}`;
}
export const year = ev => +ev.date.slice(0, 4);

/** Great-circle-free small-distance approximation, km. */
export function km(a, b) {
  const dy = (b[1] - a[1]) * 111.2, dx = (b[0] - a[0]) * 111.2 * Math.cos((a[1] + b[1]) / 2 * Math.PI / 180);
  return Math.hypot(dx, dy);
}

export async function loadEvents(base = "data/") {
  const r = await fetch(`${base}events.json`);
  if (!r.ok) throw new Error(`events.json: HTTP ${r.status}`);
  const E = await r.json();
  E.byGsrn = new Map();
  for (const ev of E.events) {
    ev.pos = [ev.lon, ev.lat];
    for (const g of ev.gsrn) { if (!E.byGsrn.has(g)) E.byGsrn.set(g, []); E.byGsrn.get(g).push(ev); }
  }
  return E;
}

export const NEARBY_KM = 3;
/** Reports for one turbine: how each relates to it ("this", "candidate", "group", "farm", "nearby"). */
export function forTurbine(E, gsrn, pos) {
  const out = [];
  for (const ev of E.byGsrn.get(gsrn) || []) {
    const rel = ev.link === "farm" ? "farm" : ev.link === "candidates" ? "candidate" : ev.link === "group" ? "group" : "this";
    out.push({ ev, rel });
  }
  for (const ev of E.events) if (ev.link === "area") {
    const d = km(pos, ev.pos);
    if (d <= NEARBY_KM) out.push({ ev, rel: "nearby", km: d });
  }
  const order = { this: 0, candidate: 1, group: 1, farm: 2, nearby: 3 };
  return out.sort((a, b) => order[a.rel] - order[b.rel] || b.ev.date.localeCompare(a.ev.date));
}

/** One sentence: how this report is tied to the turbine being viewed. */
function relationText(ev, rel, ctx) {
  const n = ev.gsrn.length;
  if (rel === "this") return ev.link === "inferred"
    ? "This turbine: the sources do not give its ID, but it is the only register turbine that fits."
    : "This turbine.";
  if (rel === "candidate") return `Possibly this turbine: it is one of ${n} register turbines that fit the report.`;
  if (rel === "group") return `This turbine's group of ${n} turbines.`;
  if (rel === "farm") return `Its wind farm${ev.farm_share ? `: ${esc(ev.farm_share)}` : ""}. The report concerns the farm, not necessarily this turbine.`;
  if (rel === "nearby") return `Reported ${ctx.km < 0.1 ? "at" : `${ctx.km.toFixed(1)} km from`} this turbine's position; the turbine involved is not identified, so this may not be about this turbine.`;
  return "";
}

/** Text describing the link without a turbine in view (log page, event panel). */
export function linkText(ev) {
  const n = ev.gsrn.length;
  switch (ev.link) {
    case "named": return "Turbine named in the sources.";
    case "inferred": return "Turbine identified from the register (the sources do not give its ID).";
    case "candidates": return `One of ${n} possible register turbines.`;
    case "group": return `${n} register turbines.`;
    case "farm": return `${esc(ev.farm)}${ev.farm_share ? `: ${esc(ev.farm_share)}` : ""}. Linked: the farm's ${n} turbines in the register data that were connected by then.`;
    default: return "Turbine not identified.";
  }
}

export function sourceList(ev) {
  return ev.sources.map(s => {
    const meta = [s.date ? fmtDate(s.date) : null, LANG[s.lang] && s.lang !== "en" ? LANG[s.lang] : null, ACCESS[s.access]].filter(Boolean);
    return `<a href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.title)}">${esc(s.publisher)}</a>${meta.length ? ` <span class="muted">(${meta.join(", ")})</span>` : ""}`;
  }).join(" · ");
}

export function kindBadge(ev) {
  const k = KINDS[ev.kind];
  return `<span class="ev-kind"><i style="background:${css(k.color)}"></i>${k.label}</span>`;
}

/**
 * A report as a card.
 * opts.rel / opts.km: relation to the turbine in view; opts.compact: title + one line; opts.extra: HTML appended.
 */
export function card(ev, opts = {}) {
  const rel = opts.rel ? `<div class="ev-rel">${relationText(ev, opts.rel, opts)}</div>` : "";
  const head = `<div class="ev-head">${kindBadge(ev)}<span>${fmtSpan(ev)}</span><span>${esc(COMPONENTS[ev.component])}</span></div>`;
  if (opts.compact) return `<article class="ev compact" data-ev="${esc(ev.id)}">${head}<h3>${esc(ev.title)}</h3>${rel}</article>`;
  const rows = [];
  if (ev.cause) rows.push(["Cause", `${esc(ev.cause)}${CAUSE[ev.cause_status] ? ` <span class="cs cs-${ev.cause_status}">${CAUSE[ev.cause_status]}</span>` : ""}`]);
  if (ev.outcome) rows.push(["Afterwards", esc(ev.outcome)]);
  if (ev.injuries) rows.push(["Injuries", esc(ev.injuries)]);
  const how = [ev.link_note, ev.date_note ? `Date: ${ev.date_note}` : null].filter(Boolean);
  return `<article class="ev" data-ev="${esc(ev.id)}">${head}<h3>${esc(ev.title)}</h3><div class="ev-place">${esc(ev.place)}</div>${rel}
    <p>${esc(ev.summary)}</p>
    ${rows.length ? `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` : ""}
    <div class="ev-src"><span class="muted">Sources:</span> ${sourceList(ev)}</div>
    ${how.length ? `<details class="ev-how"><summary>How this report is dated and tied to turbines</summary><p>${how.map(esc).join("</p><p>")}</p></details>` : ""}
    ${opts.extra || ""}</article>`;
}

/** Events sharing one map position (farm, site) become one marker. */
export function sites(E) {
  const by = new Map();
  for (const ev of E.events) {
    const k = `${ev.lat.toFixed(3)},${ev.lon.toFixed(3)}`;
    if (!by.has(k)) by.set(k, { pos: ev.pos, events: [] });
    by.get(k).events.push(ev);
  }
  for (const s of by.values()) {
    s.kind = KIND_ORDER.find(k => s.events.some(e => e.kind === k));
    s.place = s.events[0].farm || s.events[0].place;
  }
  return [...by.values()];
}

/** Locality for a news search: the first part of the register's land-parcel name, without "By", "Hgd." etc. */
export function locality(parcel) {
  if (!parcel) return null;
  const first = parcel.split(",")[0].replace(/\b(by|hgd\.?|hovedgård|markjorder|ejerlav|mark|gd\.?)\b/gi, "").replace(/\s+/g, " ").trim();
  return first.length >= 3 && !/^\d/.test(first) ? first : null;
}

/** Links to search the Danish news for more (results must be checked by the reader). */
export function newsLinks({ farm, offshore, parcel, muni }) {
  const words = "(havari OR brand OR vinge OR reparation OR nedbrud OR skade)";
  let q;
  if (farm && offshore) q = `"${farm.replace(/\s*\(.*\)/, "")}" (havmøllepark OR havvindmøllepark OR "offshore wind") ${words}`;
  else {
    const loc = locality(parcel);
    q = `vindmølle ${loc ? `"${loc}"` : ""} ${muni ? `"${muni}"` : ""} ${words}`.replace(/\s+/g, " ");
  }
  const enc = encodeURIComponent(q);
  return [
    { label: "Google News (Danish)", url: `https://news.google.com/search?q=${enc}&hl=da&gl=DK&ceid=DK:da` },
    { label: "Web search", url: `https://www.google.com/search?q=${enc}` },
  ];
}
