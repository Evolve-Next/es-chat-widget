import { h, icon } from "../../core/dom";
import { SEND_PATH } from "../icons";
import { APP_TEXT } from "../strings";

export interface Composer {
  element: HTMLElement;
  focus(): void;
  /** @returns true when the composer used the key */
  handleKey(event: KeyboardEvent): boolean;
}

const MAX_HEIGHT = 132;

/**
 * The message field and its send button.
 *
 * @param send - Resolves to true when the text was accepted. Only then the field is cleared, unless the Visitor has
 *   changed the text meanwhile.
 */
export const createComposer = (send: (text: string) => Promise<boolean>): Composer => {
  const field = h("textarea", {
    className: "field",
    attrs: { rows: "1", dir: "auto", "aria-label": APP_TEXT.composer, placeholder: APP_TEXT.placeholder },
  });
  const button = h("button", { className: "send", attrs: { type: "submit", "aria-label": APP_TEXT.send } }, [
    icon(SEND_PATH, "0 0 24 24", "currentColor"),
  ]);
  const form = h("form", { className: "composer" }, [field, button]);
  let sending = false;

  const update = () => {
    button.disabled = !field.value.trim();
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight + 2, MAX_HEIGHT)}px`;
  };

  const submit = async () => {
    const draft = field.value;
    if (sending || !draft.trim()) return;
    sending = true;
    field.focus();
    const accepted = await send(draft.trim());
    sending = false;
    if (accepted && field.value === draft) field.value = "";
    update();
  };

  field.addEventListener("input", update);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });
  update();

  return {
    element: form,
    focus: () => field.focus(),
    handleKey(event) {
      // On a touch keyboard Enter is a line break, as in WhatsApp; while an input method composes, it picks a word
      if (event.composedPath()[0] !== field || event.key !== "Enter" || event.shiftKey || event.isComposing)
        return false;
      if (window.matchMedia("(pointer: coarse)").matches) return false;
      event.preventDefault();
      void submit();
      return true;
    },
  };
};
