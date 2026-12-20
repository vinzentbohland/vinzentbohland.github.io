// Turbine type catalogue: every type in the Danish fleet, sortable, with silhouettes to scale,
// a 3D viewer and the type's data and links.
import { TurbineViewer } from "./viewer.js";
import { speedSpec } from "./mesh.js";
import * as TI from "./typeinfo.js";
import * as EV from "./events.js";

const $ = id => document.getElementById(id);
const showError = msg => { const e = $("errors"); e.style.display = "block"; e.textContent += msg + "\n"; };
window.addEventListener("error", e => { if (!/ResizeObserver loop/.test(e.message)) showError(`Error: ${e.message}`); });

const st = { sort: "n", dir: -1, q: "", lineages: new Set([...TI.LINEAGES, "Other"]), linksOnly: false, sel: null, viewer: null, compare: null };
const sp = ty => ty.kw * 1000 / (Math.PI * (ty.rotor / 2) ** 2);
const nLinks = ty => ty.links.length + (ty.curve_info.kind === "library" ? ty.curve_info.urls.length : 0);
const lin = ty => TI.LINEAGES.includes(ty.lineage) ? ty.lineage : "Other";
const norm = s => String(s).toLowerCase().replace(/[\s\-–/.,]+/g, "");

/** Side-view silhouette (tower + rotor disc) on a common scale: 240 m = 56 px. */
function silhouette(ty, H = 56) {
  const k = H / 240, hub = ty.hub[1] * k, R = ty.rotor / 2 * k, W = 64, x = W / 2;
  const c = TI.css(TI.lineageColor(ty.lineage));
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <circle cx="${x}" cy="${H - hub}" r="${R}" fill="${c}" fill-opacity="0.22" stroke="${c}" stroke-opacity="0.8" stroke-width="1"/>
    <line x1="${x}" x2="${x}" y1="${H}" y2="${H - hub}" style="stroke:var(--tower)" stroke-width="${Math.max(1, ty.rotor / 60)}"/></svg>`;
}

async function main() {
  const [TY, F, E] = await Promise.all([fetch("data/types.json").then(r => r.json()), fetch("data/fleet.json").then(r => r.json()), EV.loadEvents()]);
  st.TY = TY;
  // reports per type: via the turbines (still in the register) each report is tied to
  const idx = new Map(F.gsrn.map((g, i) => [g, i]));
  st.reports = new Map();
  for (const ev of E.events) for (const ti of new Set(ev.gsrn.filter(g => idx.has(g)).map(g => F.type[idx.get(g)]))) {
    const ty = TY.types[ti]; if (!st.reports.has(ty)) st.reports.set(ty, []); st.reports.get(ty).push(ev);
  }
  const types = TY.types.filter(t => t.known && t.n > 0);           // types of removed turbines only: on the map's time slider
  const unknown = TY.types.filter(t => !t.known).reduce((s, t) => s + t.n, 0);
  const withLinks = types.filter(t => t.links.length).length;
  $("intro").innerHTML = `${types.length} turbine types in operation in Denmark, from 1980s machines of a few dozen kW to today's 14.7 MW offshore turbines.
    Types are grouped from the register's free-text model names by manufacturer lineage, rotor diameter and rated power.
    ${withLinks} types have a checked datasheet or spec link. ${TI.num(unknown)} turbines with no usable model data are not listed.`;

  const lc = $("lineage");
  for (const l of [...TI.LINEAGES, "Other"]) {
    const b = document.createElement("button");
    b.className = "chip"; b.setAttribute("aria-pressed", "true");
    b.innerHTML = `<i style="background:${TI.css(TI.lineageColor(l))}"></i>${l}`;
    b.title = TI.LINEAGE_NOTE[l] || "All other manufacturers";
    b.onclick = () => { st.lineages.has(l) ? st.lineages.delete(l) : st.lineages.add(l); b.setAttribute("aria-pressed", st.lineages.has(l)); draw(types); };
    lc.appendChild(b);
  }
  $("filter").oninput = e => { st.q = norm(e.target.value); draw(types); };
  $("links-only").onchange = e => { st.linksOnly = e.target.checked; draw(types); };
  document.querySelectorAll("#cat th").forEach(th => th.onclick = () => {
    const k = th.dataset.k === "sil" ? "tip" : th.dataset.k;
    st.dir = st.sort === k ? -st.dir : (k === "name" ? 1 : -1); st.sort = k; draw(types);
  });
  draw(types);
  // the type in the URL hash, else the most common type (so the detail panel is never empty on a wide screen)
  const pick = () => { const id = decodeURIComponent(location.hash.slice(1)); const ty = types.find(t => t.id === id);
    if (ty) select(ty, true); else if (!location.hash && matchMedia("(min-width: 1001px)").matches) select([...types].sort((a, b) => b.n - a.n)[0]); };
  window.addEventListener("hashchange", pick);
  pick();
}

function draw(types) {
  const key = {
    name: t => t.name.toLowerCase(), kw: t => t.kw, rotor: t => t.rotor, sp, hub: t => t.hub[1], n: t => t.n, mw: t => t.mw,
    first: t => t.first, links: nLinks, tip: t => t.hub[1] + t.rotor / 2,
  }[st.sort];
  const rows = types.filter(t => st.lineages.has(lin(t)) && (!st.linksOnly || t.links.length) &&
    (!st.q || [t.name, t.brand, ...t.brands, t.lineage, ...t.register_names].some(s => norm(s).includes(st.q))))
    .sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * st.dir; });
  document.querySelectorAll("#cat th").forEach(th => {
    const k = th.dataset.k === "sil" ? "tip" : th.dataset.k;
    th.setAttribute("aria-sort", k === st.sort ? (st.dir > 0 ? "ascending" : "descending") : "none");
  });
  const yr = t => t.first.slice(0, 4) === t.last.slice(0, 4) ? t.first.slice(0, 4) : `${t.first.slice(0, 4)}–${t.last.slice(2, 4)}`;
  $("cat").tBodies[0].innerHTML = rows.map(t => `<tr data-id="${TI.esc(t.id)}" aria-selected="${t === st.sel}">
    <td class="sil">${silhouette(t)}</td>
    <td><div class="t-name">${TI.esc(t.name)}</div><div class="t-sub"><i style="background:${TI.css(TI.lineageColor(t.lineage))}"></i>${TI.esc(t.brands.join(" / "))}</div></td>
    <td class="r">${TI.power(t.kw)}</td><td class="r">${TI.num(t.rotor, 1)} m</td><td class="r hide-s">${TI.num(sp(t))}</td>
    <td class="r hide-s">${TI.num(t.hub[1])} m</td><td class="r">${TI.num(t.n)}</td><td class="r hide-s">${TI.num(t.mw, 1)}</td>
    <td class="r hide-s">${yr(t)}</td><td class="r hide-s">${nLinks(t) || "–"}</td></tr>`).join("");
  $("cat").tBodies[0].querySelectorAll("tr").forEach(tr => tr.onclick = () => select(types.find(t => t.id === tr.dataset.id)));
  $("foot").textContent = `${rows.length} of ${types.length} types shown. Silhouettes: median Danish hub height and rotor diameter, all at one scale (240 m = full cell height).`;
}

function select(ty, scroll = false) {
  st.sel = ty;
  history.replaceState(null, "", `#${encodeURIComponent(ty.id)}`);
  document.querySelectorAll("#cat tbody tr").forEach(tr => tr.setAttribute("aria-selected", tr.dataset.id === ty.id));
  if (scroll) document.querySelector(`#cat tbody tr[data-id="${CSS.escape(ty.id)}"]`)?.scrollIntoView({ block: "center" });
  const pop = st.TY.types.filter(t => t.known && t.n > 0 && t !== ty).sort((a, b) => b.n - a.n).slice(0, 40).sort((a, b) => a.rotor - b.rotor);
  if (st.viewer) { st.viewer.destroy(); st.viewer = null; }
  $("detail").innerHTML = `<h2 class="d-title">${TI.esc(ty.name)}</h2>
    <div class="d-sub">${TI.esc(ty.brands.join(" / "))} · ${TI.power(ty.kw)} · rotor Ø ${TI.num(ty.rotor, 1)} m</div>
    <div class="viewer" id="viewer"></div>
    <div class="viewer-cap"><span>Drag to rotate · scroll to zoom · orange figure 1.8 m</span>
      <label>Compare <select id="cmp"><option value="">none</option>${pop.map(t => `<option value="${TI.esc(t.id)}"${st.compare === t ? " selected" : ""}>${TI.esc(t.name)} (Ø ${TI.num(t.rotor)} m)</option>`).join("")}</select></label></div>
    <div class="d-actions"><a class="ctl" href="./?type=${encodeURIComponent(ty.id)}">Show all ${TI.num(ty.n)} on the map</a></div>
    <h2>Type</h2>${TI.typeFacts(ty)}
    <h2>Links</h2>${TI.typeLinks(ty, st.TY.sources)}
    ${reportList(ty)}
    <h2>Power curve</h2>${TI.powerCurveSvg(st.TY.wind_speed, st.TY.curves[ty.curve], ty.kw, null, 400)}${TI.curveSource(ty, st.TY.sources)}`;
  $("detail").scrollTop = 0;
  st.viewer = new TurbineViewer($("viewer"));
  const mount = () => {
    const item = t => ({ D: t.rotor, hub: t.hub[1], style: t.style, offshore: t.n_offshore > t.n / 2, label: t.name,
      spec: speedSpec(t, t.n_offshore > t.n / 2) });
    const items = [item(ty)];
    const c = st.compare;
    if (c && c !== ty) items.push(item(c));
    st.viewer.set(items);
  };
  mount();
  $("cmp").onchange = e => { st.compare = st.TY.types.find(t => t.id === e.target.value) || null; mount(); };
}

function reportList(ty) {
  const evs = st.reports.get(ty) || [];
  if (!evs.length) return "";
  return `<h2>Reports involving this type <span class="h2-note">${evs.length}</span></h2>
    <div class="muted" style="margin-bottom:6px">Damage, repair and maintenance reports about turbines of this type in Denmark. One report is not evidence of a fault of the type.</div>
    ${evs.map(ev => `<a class="ev-a" href="reports.html#${encodeURIComponent(ev.id)}">${EV.card(ev, { compact: true })}</a>`).join("")}`;
}

main().catch(e => showError(e.stack || e.message));
