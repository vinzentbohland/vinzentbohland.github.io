// Measured monthly production from the Danish Energy Agency register (data/production.json), as a chart.
// Turbines in a park ("Parknummer") are metered together: then the park's total is shown, said so plainly.
import { esc, num } from "./typeinfo.js";
import { KINDS, css, fmtSpan } from "./events.js";

const hoursIn = ym => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 1) - Date.UTC(y, m - 1, 1)) / 36e5; };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = ym => `${MON[+ym.slice(5) - 1]} ${ym.slice(0, 4)}`;

/** Per month: median capacity factor of all individually metered turbines (onshore / offshore separately). */
export function referenceCf(P, T) {
  const ref = { on: [], off: [] };
  const by = new Map(T.map(d => [d.gsrn, d]));
  for (const side of ["on", "off"]) {
    ref[side] = P.months.map((ym, k) => {
      const h = hoursIn(ym), v = [];
      for (const [g, s] of Object.entries(P.turbines)) {
        const d = by.get(g);
        if (!d || d.offshore !== (side === "off") || s[k] == null) continue;
        if (d.connected && d.connected > `${ym}-01`) continue;          // not yet connected that month
        v.push(s[k] / (d.kw / 1000 * h));
      }
      if (v.length < 15) return null;
      v.sort((a, b) => a - b);
      return v[Math.floor(v.length / 2)];
    });
  }
  return ref;
}

/** Which series describes this turbine: its own, its park's, or none. */
// cap: MWh at full power per month (park: from all its register turbines while connected; turbine: from its connection)
export function seriesFor(P, d, park) {
  if (park && P.parks[park]) { const p = P.parks[park]; return { kind: "park", mwh: p.mwh, cap: p.cap, kw: p.kw, n: p.n }; }
  if (P.turbines[d.gsrn]) return { kind: "turbine", mwh: P.turbines[d.gsrn], cap: P.months.map(ym => turbineCap(ym, d)), kw: d.kw, n: 1 };
  return null;
}
function turbineCap(ym, d) {
  const [y, m] = ym.split("-").map(Number), a = Date.UTC(y, m - 1, 1), b = Date.UTC(y, m, 1);
  const on = d.connected ? Math.max(Date.parse(d.connected + "T00:00:00Z"), a) : a;
  return Math.max(b - on, 0) / 36e5 * d.kw / 1000;
}

/** HTML for the panel section; call attach(el) after inserting it. */
export function productionBlock(P, ref, d, park, events, W = 384) {
  const s = seriesFor(P, d, park);
  if (!s) return { html: `<div class="muted">The register publishes no monthly production for this turbine${park ? " or its park" : ""}.</div>`, attach() {} };
  const months = P.months, n = months.length, H = 132, m = { l: 30, r: 4, t: 14, b: 18 };
  const cf = s.mwh.map((v, k) => v == null || !(s.cap[k] > 0) ? null : v / s.cap[k]);
  const refs = ref[d.offshore ? "off" : "on"];
  const top = Math.max(0.6, ...cf.filter(v => v != null).map(v => Math.min(v, 1)));
  const yMax = top > 0.8 ? 1 : top > 0.6 ? 0.8 : 0.6;
  const bw = (W - m.l - m.r) / n, X = k => m.l + k * bw, Y = v => H - m.b - Math.min(v, yMax) / yMax * (H - m.t - m.b);
  let g = "";
  for (const v of [0, yMax / 2, yMax]) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? "var(--grid)" : "var(--axis)"}"/><text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${Math.round(v * 100)}%</text>`;
  const connected = d.connected && !park ? d.connected.slice(0, 7) : null;
  for (let k = 0; k < n; k++) {
    if (cf[k] == null) continue;
    if (cf[k] <= 0) { g += `<rect class="zero" x="${X(k) + 0.5}" y="${Y(0) - 3}" width="${Math.max(bw - 1, 1)}" height="3" rx="1"/>`; continue; }
    const h = Math.max(Y(0) - Y(cf[k]), 1);
    g += `<rect class="bar" x="${X(k) + 0.5}" y="${Y(0) - h}" width="${Math.max(bw - 1, 1)}" height="${h}" rx="${Math.min(2, bw / 3)}"/>`;
  }
  // median of individually metered turbines: context for windy / calm months
  const pts = refs.map((v, k) => v == null ? null : `${(X(k) + bw / 2).toFixed(1)},${Y(v).toFixed(1)}`);
  let path = "", open = false;
  for (const p of pts) { if (p) { path += (open ? "L" : "M") + p; open = true; } else open = false; }
  g += `<path d="${path}" fill="none" style="stroke:var(--curve)" stroke-width="1.5" stroke-dasharray="3 2" opacity="0.8"/>`;
  // reports tied to this turbine, at their month
  const first = months[0], last = months[n - 1];
  const marks = events.filter(({ rel }) => rel !== "nearby").map(({ ev }) => ev)
    .filter(ev => ev.date.length >= 7 && ev.date.slice(0, 7) >= first && ev.date.slice(0, 7) <= last);
  for (const ev of marks) {
    const k = months.indexOf(ev.date.slice(0, 7)), x = X(k) + bw / 2;
    g += `<path d="M${x - 4},2 L${x + 4},2 L${x},9 Z" fill="${css(KINDS[ev.kind].color)}"><title>${esc(fmtSpan(ev))}: ${esc(ev.title)}</title></path>`;
  }
  for (const k of months.map((ym, k) => ym.endsWith("-01") ? k : -1).filter(k => k >= 0))
    g += `<text x="${X(k) + 2}" y="${H - 4}">${months[k].slice(0, 4)}</text>`;
  const svg = `<svg class="prod-svg" width="${W}" height="${H}" role="img" aria-label="Monthly capacity factor">${g}
    <rect class="hit" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H - m.b}" fill="transparent"/></svg>`;

  // yearly summary for complete calendar years
  const years = [...new Set(months.map(x => x.slice(0, 4)))].filter(y => months.filter(x => x.startsWith(y)).length === 12);
  const rows = years.map(y => {
    const ks = months.map((x, k) => x.startsWith(y) ? k : -1).filter(k => k >= 0);
    const have = ks.filter(k => s.mwh[k] != null);
    if (have.length < 12) return null;
    const mwh = have.reduce((a, k) => a + s.mwh[k], 0), cap = have.reduce((a, k) => a + (s.cap[k] || 0), 0);
    const zero = have.filter(k => s.mwh[k] <= 0).length;
    return `<tr><td>${y}</td><td>${num(mwh)} MWh</td><td>${cap > 0 ? `${num(mwh / cap * 100)}%` : "–"}</td><td>${zero ? String(zero) : "–"}</td></tr>`;
  }).filter(Boolean);
  const odd = cf.some(v => v != null && v > 1) || rows.some(r => +r.match(/<td>([\d.]+)%/)?.[1] > 60)
    ? `<div class="prod-warn">Some values are implausibly high for this turbine's rated power: the register's capacity or metered production is probably wrong here.</div>` : "";
  const zeros = cf.map((v, k) => v != null && v <= 0 ? k : -1).filter(k => k >= 0);
  const runs = [];
  for (const k of zeros) { const r = runs[runs.length - 1]; if (r && r[1] === k - 1) r[1] = k; else runs.push([k, k]); }
  const zeroText = runs.length ? `No production recorded in ${runs.map(([a, b]) => a === b ? label(months[a]) : `${label(months[a])} – ${label(months[b])}`).join(", ")}.` : "";
  const who = s.kind === "park"
    ? `Production of the whole park this turbine belongs to (today ${s.n} turbine${s.n > 1 ? "s" : ""}, ${num(s.kw / 1000, 1)} MW): the register reports it only for the park. The capacity factor uses the park's capacity in each month, including turbines since removed.`
    : "This turbine's own metered production.";
  const html = `${odd}${svg}<div class="vtip"></div>
    <div class="prod-legend"><span><i class="sw bar"></i>capacity factor per month</span><span><i class="sw ref"></i>median of all individually metered ${d.offshore ? "offshore" : "onshore"} turbines</span>${marks.length ? `<span><i class="sw mark"></i>report</span>` : ""}</div>
    ${rows.length ? `<table class="kv prod-years"><tr><td>Year</td><td>Production</td><td>Capacity factor</td><td>Months at 0</td></tr>${rows.join("")}</table>` : ""}
    <div class="muted" style="margin-top:6px">${who} ${zeroText} ${connected && connected > first ? `Connected ${label(connected)}.` : ""}
    A month at zero means no production was recorded, for whatever reason (fault, repair, curtailment or a metering gap); the register does not say which.</div>`;
  const attach = el => {
    const hit = el.querySelector(".prod-svg .hit"), tip = el.querySelector(".vtip");
    if (!hit) return;
    hit.addEventListener("mousemove", e => {
      const r = hit.getBoundingClientRect(), k = Math.floor((e.clientX - r.left) / bw);
      if (k < 0 || k >= n) return;
      const ev = marks.filter(x => x.date.slice(0, 7) === months[k]);
      tip.style.display = "block";
      tip.innerHTML = `<b>${label(months[k])}</b>: ${s.mwh[k] == null ? "no data" : `${num(s.mwh[k], s.mwh[k] < 10 ? 1 : 0)} MWh · ${num(cf[k] * 100)}%`}`
        + (refs[k] != null ? ` <span class="muted">(median ${num(refs[k] * 100)}%)</span>` : "")
        + ev.map(x => `<br>${esc(x.title)}`).join("");
      const box = el.getBoundingClientRect();
      tip.style.left = `${Math.min(Math.max(e.clientX - box.left - 80, 0), W - 230)}px`;
      tip.style.top = `${r.top - box.top - 26}px`;
    });
    hit.addEventListener("mouseleave", () => { tip.style.display = "none"; });
  };
  return { html, attach };
}

/**
 * Yearly production of a removed turbine (register: historical file to 2022, current file from 2023).
 * prodY: [first year, [MWh per year]] or undefined. Capacity factor uses the hours connected in each year.
 * Values equal to a neighbouring year's are drawn grey: in the 1980s-90s the register often repeats one
 * value for many years, which cannot be a metered result.
 */
export function yearlyBlock(prodY, d, events, W = 384) {
  if (!prodY) return { html: `<div class="muted">The register gives no production for this turbine.</div>`, attach() {} };
  const [y0, mwh] = prodY, n = mwh.length, H = 120, m = { l: 30, r: 4, t: 14, b: 18 };
  const on = Date.parse(d.connected + "T00:00:00Z"), off = Date.parse(d.removed + "T00:00:00Z");
  const cap = mwh.map((_, k) => {
    const a = Math.max(Date.UTC(y0 + k, 0, 1), on), b = Math.min(Date.UTC(y0 + k + 1, 0, 1), off);
    return Math.max(b - a, 0) / 36e5 * d.kw / 1000;
  });
  const cf = mwh.map((v, k) => v == null || !(cap[k] > 0) ? null : v / cap[k]);
  const rep = mwh.map((v, k) => v > 0 && (mwh[k - 1] === v || mwh[k + 1] === v));
  const yMax = Math.max(0.4, ...cf.filter(v => v != null).map(v => Math.min(v, 1))) > 0.4 ? 0.8 : 0.4;
  const bw = (W - m.l - m.r) / Math.max(n, 8), X = k => m.l + k * bw, Y = v => H - m.b - Math.min(v, yMax) / yMax * (H - m.t - m.b);
  let g = "";
  for (const v of [0, yMax / 2, yMax]) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? "var(--grid)" : "var(--axis)"}"/><text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${Math.round(v * 100)}%</text>`;
  for (let k = 0; k < n; k++) {
    if (cf[k] == null) continue;
    if (cf[k] <= 0) { g += `<rect class="zero" x="${X(k) + 0.5}" y="${Y(0) - 3}" width="${Math.max(bw - 1, 1)}" height="3" rx="1"/>`; continue; }
    const h = Math.max(Y(0) - Y(cf[k]), 1);
    g += `<rect class="bar${rep[k] ? " rep" : ""}" x="${X(k) + 0.5}" y="${Y(0) - h}" width="${Math.max(bw - 1, 1)}" height="${h}" rx="${Math.min(2, bw / 3)}"/>`;
  }
  const marks = events.filter(({ rel }) => rel !== "nearby").map(({ ev }) => ev).filter(ev => +ev.date.slice(0, 4) >= y0 && +ev.date.slice(0, 4) < y0 + n);
  for (const ev of marks) {
    const x = X(+ev.date.slice(0, 4) - y0) + bw / 2;
    g += `<path d="M${x - 4},2 L${x + 4},2 L${x},9 Z" fill="${css(KINDS[ev.kind].color)}"><title>${esc(fmtSpan(ev))}: ${esc(ev.title)}</title></path>`;
  }
  const step = n > 30 ? 10 : n > 12 ? 5 : n > 6 ? 2 : 1;
  for (let k = 0; k < n; k++) if ((y0 + k) % step === 0) g += `<text x="${X(k) + bw / 2}" y="${H - 4}" text-anchor="middle">${y0 + k}</text>`;
  const anyRep = rep.some(Boolean), anyZero = cf.some(v => v != null && v <= 0);
  const odd = cf.some(v => v != null && v > 1);
  const html = `${odd ? `<div class="prod-warn">Some values are implausibly high for this turbine's rated power: the register's capacity or production is probably wrong here.</div>` : ""}
    <svg class="prod-svg" width="${W}" height="${H}" role="img" aria-label="Yearly capacity factor">${g}
    <rect class="hit" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H - m.b}" fill="transparent"/></svg><div class="vtip"></div>
    <div class="prod-legend"><span><i class="sw bar"></i>capacity factor per year</span>${anyRep ? `<span><i class="sw rep"></i>same value as a neighbouring year</span>` : ""}${marks.length ? `<span><i class="sw mark"></i>report</span>` : ""}</div>
    <div class="muted" style="margin-top:6px">${anyRep ? "Grey years repeat the value of the year before or after: the register then holds a fixed or estimated figure, not a metered one. " : ""}${anyZero ? "Red marks: no production recorded that year. " : ""}The first and last years count only the time the turbine was connected.</div>`;
  const attach = el => {
    const hit = el.querySelector(".prod-svg .hit"), tip = el.querySelector(".vtip");
    hit.addEventListener("mousemove", e => {
      const r = hit.getBoundingClientRect(), k = Math.floor((e.clientX - r.left) / bw);
      if (k < 0 || k >= n) return;
      tip.style.display = "block";
      tip.innerHTML = `<b>${y0 + k}</b>: ${mwh[k] == null ? "no data" : `${num(mwh[k], mwh[k] < 10 ? 1 : 0)} MWh${cf[k] != null ? ` · ${num(cf[k] * 100)}%` : ""}${rep[k] ? " (repeated value)" : ""}`}`
        + marks.filter(x => +x.date.slice(0, 4) === y0 + k).map(x => `<br>${esc(x.title)}`).join("");
      const box = el.getBoundingClientRect();
      tip.style.left = `${Math.min(Math.max(e.clientX - box.left - 80, 0), W - 230)}px`;
      tip.style.top = `${r.top - box.top - 26}px`;
    });
    hit.addEventListener("mouseleave", () => { tip.style.display = "none"; });
  };
  return { html, attach };
}
