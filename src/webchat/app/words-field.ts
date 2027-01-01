import { h } from "../../core/dom";
import { APP_TEXT } from "../strings";

export interface WordsField {
  element: HTMLElement;
  value(): string;
  /** Says what is wrong and goes there. @returns whether the text is short enough */
  check(): boolean;
}

/** The counter shows from this many characters before the limit on. */
const NEAR = 100;
let made = 0;

/** A small text field with a limit that never cuts a text: it counts near the limit, and refuses above it. */
export const createWordsField = (label: string, limit: number, say: (text: string) => void): WordsField => {
  const id = `words-${++made}`;
  const field = h("textarea", {
    className: "field words",
    attrs: { rows: "1", dir: "auto", "aria-label": label, placeholder: label, "aria-describedby": id },
  });
  const counter = h("p", { className: "hint", attrs: { id } });
  counter.hidden = true;
  const used = () => [...field.value.trim()].length;
  field.addEventListener("input", () => {
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight + 2, 96)}px`;
    const over = used() - limit;
    const wasOver = counter.classList.contains("error");
    counter.hidden = over < -NEAR;
    counter.textContent = counter.hidden ? "" : APP_TEXT.counter(used(), limit);
    if (over > 0) counter.textContent += ` · ${APP_TEXT.tooLongBy(over)}`;
    counter.classList.toggle("error", over > 0);
    field.setAttribute("aria-invalid", String(over > 0));
    if (over > 0 && !wasOver) say(APP_TEXT.tooLongBy(over));
  });
  return {
    element: h("div", { className: "words-box" }, [field, counter]),
    value: () => field.value.trim(),
    check() {
      const over = used() - limit;
      if (over <= 0) return true;
      say(APP_TEXT.tooLongBy(over));
      field.focus();
      return false;
    },
  };
};
