import { h } from "../../core/dom";
import type { LocationShare, LocationState } from "../actions";
import { PIN_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { coordinates, mapPicture, openInMaps } from "./place";
import { button, glyph } from "./ui";
import type { WordsField } from "./words-field";
import { createWordsField } from "./words-field";

/** What takes the place of the message field until the Visitor confirms a location. */
export interface LocationSheet {
  element: HTMLElement;
  readonly isOpen: boolean;
  focus(): void;
}

/** Of a name and of an address in the contract. */
const WORDS = 1000;

export const createLocationSheet = (options: {
  location: LocationShare;
  onChange(): void;
  onStuck(): void;
  say(text: string): void;
}): LocationSheet => {
  const { location, say } = options;
  const element = h("div", {
    className: "location-sheet sheet",
    attrs: { role: "group", "aria-label": APP_TEXT.location, lang: "en" },
  });
  let first: HTMLElement | null = null;
  let phase: LocationState["phase"] = "idle";

  const build = (state: LocationState): HTMLElement[] => {
    const cancel = button("button", APP_TEXT.cancel, () => location.discard());
    first = cancel;
    if (state.phase === "asking") {
      return [
        h("p", { className: "sheet-line" }, [glyph(PIN_PATH), h("span", { text: APP_TEXT.findingLocation })]),
        h("div", { className: "actions" }, [cancel]),
      ];
    }
    if (state.phase !== "preview") return [];
    const name: WordsField = createWordsField(APP_TEXT.placeName, WORDS, say);
    const address: WordsField = createWordsField(APP_TEXT.placeAddress, WORDS, say);
    const send = button("button primary", APP_TEXT.sendLocation, () => {
      if (!name.check() || !address.check()) return;
      if (location.send({ name: name.value(), address: address.value() }) === null) options.onStuck();
    });
    const link = openInMaps(state);
    return [
      h("div", { className: "sheet-scroll" }, [
        h("p", { className: "sheet-line", text: APP_TEXT.confirmLocation }),
        h("div", { className: "place-line" }, [
          mapPicture(),
          h("div", {}, [h("p", { text: coordinates(state) }), ...(link ? [link] : [])]),
        ]),
        name.element,
        address.element,
      ]),
      h("div", { className: "actions" }, [cancel, send]),
    ];
  };

  location.subscribe((state) => {
    if (state.phase === phase) return;
    phase = state.phase;
    element.replaceChildren(...build(state));
    options.onChange();
    if (phase === "asking") say(APP_TEXT.findingLocation);
    if (phase === "preview") say(APP_TEXT.confirmLocation);
  });

  return {
    element,
    get isOpen() {
      const now = location.getState().phase;
      return now === "asking" || now === "preview";
    },
    focus: () => first?.focus(),
  };
};
