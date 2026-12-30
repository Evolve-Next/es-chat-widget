import { h } from "../../core/dom";
import { mapsLink } from "../actions";
import { PIN_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { glyph, newTabNote } from "./ui";

/**
 * A drawn map with a pin: a real one would tell a map service who looks at which place. It is the same for every place, so
 * it is only decoration: the name, the address or the coordinates beside it are what counts.
 */
export const mapPicture = () => h("div", { className: "map", attrs: { "aria-hidden": "true" } }, [glyph(PIN_PATH)]);

/** Opens the place in a map of the Visitor's choice; null for a place that does not exist. */
export const openInMaps = (place: { latitude: number; longitude: number }): HTMLElement | null => {
  const href = mapsLink(place);
  if (!href) return null;
  return h("a", { className: "option", attrs: { href, target: "_blank", rel: "noopener noreferrer", lang: "en" } }, [
    h("span", { text: APP_TEXT.openInMaps }),
    newTabNote(),
  ]);
};

/** Five decimals are about a metre. */
export const coordinates = ({ latitude, longitude }: { latitude: number; longitude: number }) =>
  `${Number(latitude.toFixed(5))}, ${Number(longitude.toFixed(5))}`;

export const locationCard = (place: {
  latitude: number;
  longitude: number;
  name?: string | null;
  address?: string | null;
}): HTMLElement[] => {
  const link = openInMaps(place);
  return [
    mapPicture(),
    h("p", { className: "kind" }, [
      h("span", { className: "sr-only", text: `${APP_TEXT.location}: ` }),
      h("span", { attrs: { dir: "auto" }, text: place.name || APP_TEXT.location }),
    ]),
    h("p", { attrs: { dir: "auto" }, text: place.address || coordinates(place) }),
    ...(link ? [link] : []),
  ];
};
