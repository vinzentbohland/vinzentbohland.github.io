// Report log: every damage, repair, maintenance and outage report, with filters and how it was collected.
import * as TI from "./typeinfo.js";
import * as EV from "./events.js";

const $ = id => document.getElementById(id);
const showError = msg => { const e = $("errors"); e.style.display = "block"; e.textContent += msg + "\n"; };
window.addEventListener("error", e => showError(`Error: ${e.message}`));
const norm = s => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[\s\-–/.,]+/g, " ");

const st = { kinds: new Set(EV.KIND_ORDER), place: "all", comp: "", tied: false, q: "" };

async function main() {
  const [E, F, TY] = await Promise.all([EV.loadEvents(), fetch("data/fleet.json").then(r => r.json()), fetch("data/types.json").then(r => r.json())]);
  const idx = new Map(F.gsrn.map((g, i) => [g, i]));
  const offshore = ev => ev.link === "farm" || ev.gsrn.some(g => idx.has(g) && F.offshore[idx.get(g)]);
  for (const ev of E.events) {
    ev.active = ev.gsrn.filter(g => idx.has(g));
    ev.offshore = offshore(ev);
    ev.text = norm([ev.summary, ev.cause, ...EV.searchWords(ev)].join(" "));
  }
  const evs = E.events, years = evs.map(EV.year);
  const tied = new Set(evs.flatMap(e => e.active));
  const srcs = new Set(evs.flatMap(e => e.sources.map(s => s.url)));
  $("intro").innerHTML = `What has gone wrong with Danish wind turbines, and how it was repaired: ${evs.length} reports from
    ${Math.min(...years)} to ${Math.max(...years)}, each read in its sources and tied, where possible, to turbines in the
    Danish Energy Agency's register. Open a turbine on the <a href="index.html">map</a> to see the reports that concern it,
    and its measured monthly production. <a href="#method">How the reports were collected</a>.`;
  $("tiles").innerHTML = [
    ["Reports", evs.length], ["Damage or failure", evs.filter(e => e.kind === "incident").length],
    ["Turbines tied", TI.num(tied.size), "in today's register"], ["Sources", srcs.size, "all opened and checked"],
  ].map(([l, v, s]) => `<div class="tile"><div class="lbl">${l}</div><div class="val">${v}</div>${s ? `<div class="muted">${s}</div>` : ""}</div>`).join("");
  $("checked").textContent = `Sources checked on ${EV.fmtDate(E.checked)}.`;
  drawYears(evs);
  $("kind-legend").innerHTML = EV.KIND_ORDER.map(k => `<span><i style="background:${EV.css(EV.KINDS[k].color)}"></i>${EV.KINDS[k].label}</span>`).join("");

  const fk = $("f-kind");
  for (const k of EV.KIND_ORDER) {
    const b = document.createElement("button");
    b.className = "chip"; b.setAttribute("aria-pressed", "true");
    b.innerHTML = `<i style="background:${EV.css(EV.KINDS[k].color)}"></i>${EV.KINDS[k].short} <span class="muted">${evs.filter(e => e.kind === k).length}</span>`;
    b.onclick = () => { st.kinds.has(k) ? st.kinds.delete(k) : st.kinds.add(k); b.setAttribute("aria-pressed", st.kinds.has(k)); draw(evs, F, TY, idx); };
    fk.appendChild(b);
  }
  const fp = $("f-place");
  for (const [k, label] of [["all", "On- and offshore"], ["onshore", "Onshore"], ["offshore", "Offshore"]]) {
    const b = document.createElement("button");
    b.className = "chip"; b.textContent = label; b.setAttribute("aria-pressed", k === st.place);
    b.onclick = () => { st.place = k; fp.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", c === b)); draw(evs, F, TY, idx); };
    fp.appendChild(b);
  }
  const comps = [...new Set(evs.map(e => e.component))].sort((a, b) => EV.COMPONENTS[a].localeCompare(EV.COMPONENTS[b]));
  $("f-comp").innerHTML += comps.map(c => `<option value="${c}">${EV.COMPONENTS[c]} (${evs.filter(e => e.component === c).length})</option>`).join("");
  $("f-comp").onchange = e => { st.comp = e.target.value; draw(evs, F, TY, idx); };
  $("f-tied").onchange = e => { st.tied = e.target.checked; draw(evs, F, TY, idx); };
  $("q").oninput = e => { st.q = norm(e.target.value).trim(); draw(evs, F, TY, idx); };
  draw(evs, F, TY, idx);
  if (location.hash.length > 1) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}

function draw(evs, F, TY, idx) {
  const rows = evs.filter(e => st.kinds.has(e.kind) && (st.place === "all" || (st.place === "offshore") === e.offshore)
    && (!st.comp || e.component === st.comp) && (!st.tied || e.active.length)
    && (!st.q || st.q.split(" ").every(w => e.text.includes(w))));
  $("count").textContent = rows.length === evs.length ? `${evs.length} reports, newest first.` : `${rows.length} of ${evs.length} reports.`;
  $("list").innerHTML = rows.map(ev => {
    const ts = ev.active.map(g => idx.get(g));
    const name = i => { const ty = TY.types[F.type[i]]; return ty.known ? ty.name : "turbine"; };
    const shown = ts.slice(0, 8).map(i => `<a href="./?turbine=${F.gsrn[i]}" title="GSRN ${F.gsrn[i]}">${TI.esc(name(i))} (${F.connected[i]?.slice(0, 4) ?? "?"})</a>`);
    const gone = ev.gsrn.length - ts.length;
    const turbines = ev.link === "farm" ? `<div class="rep-turbines">${EV.linkText(ev)}</div>` : ev.gsrn.length ? `<div class="rep-turbines">${EV.linkText(ev)} ${shown.join(" · ")}${ts.length > 8 ? ` · and ${ts.length - 8} more` : ""}${gone ? ` · ${gone} no longer in the register` : ""}</div>` : "";
    const extra = `${turbines}
      <div class="rep-actions"><a class="ctl" href="./?event=${encodeURIComponent(ev.id)}">Show on the map</a></div>`;
    return EV.card(ev, { extra }).replace(`<article class="ev"`, `<article class="ev" id="${TI.esc(ev.id)}"`);
  }).join("") || `<div class="ev-empty">No report matches the filter.</div>`;
}

function drawYears(evs) {
  const el = $("years"), W = Math.min(el.clientWidth || 800, 860), H = 130, m = { l: 26, r: 4, t: 8, b: 18 };
  const y0 = Math.min(...evs.map(EV.year)), y1 = new Date().getFullYear(), n = y1 - y0 + 1;
  const counts = Array.from({ length: n }, () => Object.fromEntries(EV.KIND_ORDER.map(k => [k, 0])));
  for (const e of evs) counts[EV.year(e) - y0][e.kind]++;
  const tot = counts.map(c => Object.values(c).reduce((a, b) => a + b, 0)), max = Math.max(...tot, 1);
  const top = max <= 4 ? 4 : Math.ceil(max / 2) * 2;
  const bw = (W - m.l - m.r) / n, Y = v => H - m.b - v / top * (H - m.t - m.b);
  let s = "";
  for (const v of [0, top / 2, top]) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? "var(--grid)" : "var(--axis)"}"/><text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
  counts.forEach((c, k) => {
    let acc = 0;
    for (const kind of EV.KIND_ORDER) {
      if (!c[kind]) continue;
      const y = Y(acc + c[kind]), h = Y(acc) - y - (acc ? 2 : 0);   // 2 px gap between stacked segments
      s += `<rect x="${m.l + k * bw + 1}" y="${y}" width="${Math.max(bw - 2, 1)}" height="${Math.max(h, 1)}" rx="2" fill="${EV.css(EV.KINDS[kind].color)}"><title>${y0 + k}: ${c[kind]} ${EV.KINDS[kind].label.toLowerCase()}</title></rect>`;
      acc += c[kind];
    }
  });
  for (let yr = Math.ceil(y0 / 5) * 5; yr <= y1; yr += 5) s += `<text x="${m.l + (yr - y0 + 0.5) * bw}" y="${H - 4}" text-anchor="middle">${yr}</text>`;
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Reports per year by kind">${s}</svg>`;
}

main().catch(e => showError(e.stack || e.message));
