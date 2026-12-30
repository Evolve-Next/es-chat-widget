import { h, icon } from "../../core/dom";
import { TEXT_LIMIT } from "../contract";
import type { ConversationState } from "../conversation";
import { SEND_PATH } from "../icons";
import { APP_TEXT } from "../strings";

export interface Composer {
  element: HTMLElement;
  focus(): void;
  update(state: ConversationState): void;
  /** Puts a text that was not sent back into the field, before what is there. */
  restore(text: string): void;
  /** @returns true when the composer used the key */
  handleKey(event: KeyboardEvent): boolean;
}

export interface ComposerOptions {
  /** @returns whether the text was taken. If not, it stays in the field. */
  send(text: string): boolean;
  typing(active: boolean): void;
  say(text: string): void;
}

/**
 * Whether the key belongs to an input method that is composing a word. Safari ends the composition before the key event
 * that ended it, so there only the key code 229 tells (WebKit bug 165004).
 */
export const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229;

const MAX_HEIGHT = 132;
/** The counter shows from here on. */
const NEAR_LIMIT = TEXT_LIMIT - 200;
const TURNSTILE_PRIVACY = "https://www.cloudflare.com/turnstile-privacy-policy/";

/** The message field and its send button, and above them why a message has to wait. */
export const createComposer = ({ send, typing, say }: ComposerOptions): Composer => {
  const field = h("textarea", {
    className: "field",
    attrs: {
      rows: "1",
      dir: "auto",
      "aria-label": APP_TEXT.composer,
      "aria-describedby": "counter",
      placeholder: APP_TEXT.placeholder,
    },
  });
  const button = h("button", { className: "send", attrs: { type: "submit", "aria-label": APP_TEXT.send } }, [
    icon(SEND_PATH, "0 0 24 24", "currentColor"),
  ]);
  const hint = h("p", { className: "hint" });
  const counter = h("p", { className: "hint", attrs: { id: "counter" } });
  const form = h("form", { className: "composer" }, [hint, counter, field, button]);
  hint.hidden = counter.hidden = true;

  /** Characters as the API counts them, not UTF-16 units. */
  const extra = () => [...field.value.trim()].length - TEXT_LIMIT;

  const draw = () => {
    button.disabled = !field.value.trim();
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight + 2, MAX_HEIGHT)}px`;
    // Never more characters than UTF-16 units, so most texts need no counting
    const over = field.value.length > NEAR_LIMIT ? extra() : -TEXT_LIMIT;
    const wasTooLong = field.getAttribute("aria-invalid") === "true";
    counter.hidden = over + TEXT_LIMIT <= NEAR_LIMIT;
    counter.textContent = counter.hidden
      ? ""
      : `${APP_TEXT.counter(over + TEXT_LIMIT, TEXT_LIMIT)}${over > 0 ? ` · ${APP_TEXT.tooLong(over)}` : ""}`;
    counter.classList.toggle("error", over > 0);
    field.setAttribute("aria-invalid", String(over > 0));
    if (over > 0 && !wasTooLong) say(APP_TEXT.tooLong(over));
  };

  const submit = () => {
    const text = field.value.trim();
    if (!text) return;
    field.focus();
    const over = extra();
    if (over > 0) return say(APP_TEXT.tooLong(over));
    if (!send(text)) return;
    field.value = "";
    draw();
  };

  let limitedUntil: number | null = null;
  let isVerifying = false;
  let countdown: ReturnType<typeof setInterval> | undefined;
  const drawHint = () => {
    const wait = limitedUntil ? Math.ceil((limitedUntil - Date.now()) / 1000) : 0;
    if (isVerifying) {
      hint.replaceChildren(
        `${APP_TEXT.verifying} `,
        h("a", {
          attrs: { href: TURNSTILE_PRIVACY, target: "_blank", rel: "noopener noreferrer" },
          text: APP_TEXT.turnstilePrivacy,
        }),
      );
    } else {
      hint.textContent = wait > 0 ? APP_TEXT.limited(wait) : "";
    }
    hint.hidden = !hint.textContent;
  };

  field.addEventListener("input", () => {
    draw();
    typing(field.value.trim() !== "");
  });
  field.addEventListener("blur", () => typing(false));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });
  draw();

  return {
    element: form,
    focus: () => field.focus(),
    update(state) {
      if (state.isVerifying === isVerifying && state.limitedUntil === limitedUntil) return;
      if (state.isVerifying && !isVerifying) say(APP_TEXT.verifying);
      const isNewLimit = state.limitedUntil !== null && state.limitedUntil !== limitedUntil;
      ({ isVerifying, limitedUntil } = state);
      clearInterval(countdown);
      if (limitedUntil) countdown = setInterval(drawHint, 1000);
      drawHint();
      // Once, not every second
      if (isNewLimit && !isVerifying) say(hint.textContent);
    },
    restore(text) {
      field.value = [text, field.value].filter((part) => part.trim()).join("\n");
      draw();
    },
    handleKey(event) {
      // On a touch keyboard Enter is a line break, as in WhatsApp; while an input method composes, it picks a word
      if (event.composedPath()[0] !== field || event.key !== "Enter" || event.shiftKey || isComposing(event))
        return false;
      if (window.matchMedia("(pointer: coarse)").matches) return false;
      event.preventDefault();
      submit();
      return true;
    },
  };
};
