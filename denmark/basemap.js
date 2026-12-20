// Basemap: vector tiles for Denmark hosted on this site (basemap/denmark.pmtiles, built from OpenStreetMap data
// via Overture Maps, see tools/denmark_basemap.md), drawn in the site's light or dark colours.
/* global pmtiles, maplibregl */

const BASE = new URL("basemap/", import.meta.url).href;
let registered = false;

const PALETTE = {
  light: {
    sea: "#d6e2ea", earth: "#f3f2ee", water: "#c4d6e2", forest: "#e1e8d9", wetland: "#e3e9e4", sand: "#efe9da",
    urban: "#e8e5df", industrial: "#e4e2e6", road: "#ffffff", casing: "#d4d2cc", major: "#f2dfb6", majorCasing: "#d9c39a",
    rail: "#b9b9bd", county: "#c3c0c8", country: "#8e8a99", label: "#4a5561", halo: "#f8f9f8", city: "#17212b",
  },
  dark: {
    sea: "#0c1218", earth: "#18202a", water: "#0c1218", forest: "#1a2620", wetland: "#1a2427", sand: "#222420",
    urban: "#1f2731", industrial: "#212532", road: "#2a333d", casing: "#18202a", major: "#3a4350", majorCasing: "#18202a",
    rail: "#38414c", county: "#323b47", country: "#5a6573", label: "#8e9ba7", halo: "#12171d", city: "#d9e0e7",
  },
};

export const scheme = () => window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

/** A plain style used if the tiles cannot be loaded, so the turbines still show. */
export function fallbackStyle(s = scheme()) {
  return { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": PALETTE[s].earth } }] };
}

export function basemapStyle(s = scheme()) {
  if (!registered && window.pmtiles) {
    maplibregl.addProtocol("pmtiles", new pmtiles.Protocol().tile);
    registered = true;
  }
  const c = PALETTE[s];
  const line = (id, filter, color, width, extra = {}) => ({
    id, type: "line", source: "dk", "source-layer": "roads", filter, layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": width, ...extra },
  });
  const w = (stops) => ["interpolate", ["exponential", 1.6], ["zoom"], ...stops];
  const isMajor = ["in", ["get", "kind"], ["literal", ["motorway", "trunk"]]];
  const isMid = ["in", ["get", "kind"], ["literal", ["primary", "secondary"]]];
  const isMinor = ["==", ["get", "kind"], "tertiary"];
  return {
    version: 8,
    glyphs: `${BASE}fonts/{fontstack}/{range}.pbf`,
    sources: {
      dk: {
        type: "vector", url: `pmtiles://${BASE}denmark.pmtiles`, maxzoom: 12,
        attribution: "© <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors, Overture Maps Foundation",
      },
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": c.sea } },
      { id: "earth", type: "fill", source: "dk", "source-layer": "earth", paint: { "fill-color": c.earth } },
      { id: "landcover", type: "fill", source: "dk", "source-layer": "landcover",
        paint: { "fill-color": ["match", ["get", "kind"], "forest", c.forest, "wetland", c.wetland, "sand", c.sand, c.earth] } },
      { id: "landuse", type: "fill", source: "dk", "source-layer": "landuse",
        paint: { "fill-color": ["match", ["get", "kind"], "industrial", c.industrial, c.urban] } },
      { id: "water", type: "fill", source: "dk", "source-layer": "water", paint: { "fill-color": c.water } },
      { id: "county", type: "line", source: "dk", "source-layer": "boundaries", filter: ["==", ["get", "kind"], "county"], minzoom: 8,
        paint: { "line-color": c.county, "line-width": 0.8, "line-dasharray": [3, 2] } },
      { id: "country", type: "line", source: "dk", "source-layer": "boundaries", filter: ["==", ["get", "kind"], "country"],
        paint: { "line-color": c.country, "line-width": 1.2 } },
      line("rail", ["==", ["get", "kind"], "rail"], c.rail, w([8, 0.4, 14, 1.4]), { "line-dasharray": [3, 2] }),
      line("minor-casing", isMinor, c.casing, w([11, 1, 16, 7])),
      line("mid-casing", isMid, c.casing, w([7, 1, 16, 11])),
      line("major-casing", isMajor, c.majorCasing, w([5, 1, 16, 14])),
      line("minor", isMinor, c.road, w([11, 0.5, 16, 5])),
      line("mid", isMid, c.road, w([7, 0.5, 16, 9])),
      line("major", isMajor, c.major, w([5, 0.6, 16, 11])),
      { id: "places", type: "symbol", source: "dk", "source-layer": "places",
        layout: {
          "text-field": ["get", "name"], "text-font": ["case", [">=", ["get", "rank"], 3], ["literal", ["Noto Sans Medium"]], ["literal", ["Noto Sans Regular"]]],
          "text-size": ["interpolate", ["linear"], ["zoom"], 5, ["match", ["get", "rank"], 4, 13, 3, 11, 10], 12, ["match", ["get", "rank"], 4, 18, 3, 15, 2, 13, 11]],
          "symbol-sort-key": ["-", 10, ["get", "rank"]], "text-padding": 4, "text-max-width": 8,
        },
        paint: { "text-color": ["case", [">=", ["get", "rank"], 3], c.city, c.label], "text-halo-color": c.halo, "text-halo-width": 1.4 } },
    ],
  };
}
