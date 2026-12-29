import { element } from "./dom";
import { WORLD_LAND } from "./world-land";

/** Offline, regional preview with a true coordinate marker; no map request or visitor coordinate leaves the widget. */
export function locationMap(doc: Document, latitude: number, longitude: number): HTMLElement {
  const figure = element(doc, "figure", undefined, { class: "wc-location-map" });
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  const x = longitude + 180,
    y = 90 - latitude;
  const left = x - 36,
    top = Math.max(0, Math.min(180 - 42, y - 21));
  svg.setAttribute("viewBox", [left, top, 72, 42].join(" "));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Regional map of " + latitude.toFixed(5) + ", " + longitude.toFixed(5));
  const shape = (tag: string, attrs: Record<string, string>) => {
    const node = doc.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([n, v]) => node.setAttribute(n, v));
    svg.append(node);
    return node;
  };
  shape("rect", { x: String(left), y: String(top), width: "72", height: "42", fill: "#dce9ef" });
  for (const shift of [-360, 0, 360])
    shape("path", {
      d: WORLD_LAND,
      transform: "translate(" + shift + " 0)",
      fill: "#e7e6d7",
      stroke: "#b8c2ae",
      "stroke-width": ".2",
      "fill-rule": "evenodd",
    });
  for (let lon = Math.ceil(left / 10) * 10; lon < left + 72; lon += 10)
    shape("line", {
      x1: String(lon),
      x2: String(lon),
      y1: String(top),
      y2: String(top + 42),
      stroke: "#688593",
      "stroke-opacity": ".22",
      "stroke-width": ".15",
    });
  for (let lat = Math.ceil(top / 10) * 10; lat < top + 42; lat += 10)
    shape("line", {
      x1: String(left),
      x2: String(left + 72),
      y1: String(lat),
      y2: String(lat),
      stroke: "#688593",
      "stroke-opacity": ".22",
      "stroke-width": ".15",
    });
  shape("circle", { cx: String(x), cy: String(y), r: "3.4", fill: "#166353", "fill-opacity": ".2" });
  shape("circle", { cx: String(x), cy: String(y), r: "1.8", fill: "#166353", stroke: "#fff", "stroke-width": ".6" });
  figure.append(svg, element(doc, "figcaption", "Regional preview · Natural Earth", { class: "wc-meta" }));
  return figure;
}
