import { h } from "../../core/dom";
import { TEXT_LIMIT } from "../contract";
import { APP_TEXT } from "../strings";
import { glyph } from "./ui";

export interface Composer {
  element: HTMLElement;
  /** Shown in the place of the foot line while Turnstile checks the request. */
  check: HTMLElement;
  focus(): void;
  destroy(): void;
  /** @param limitedUntil milliseconds since 1970, if that is what to tell the Visitor now */
  update(isVerifying: boolean, limitedUntil: number | null): void;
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
  /** Called when the Turnstile notice starts or finishes taking the place of the foot line. */
  onCheck(active: boolean): void;
  /** Above the field, and before it. */
  above: HTMLElement;
  before: HTMLElement[];
}

/**
 * Whether the key belongs to an input method that is composing a word. Safari ends the composition before the key event
 * that ended it, so there only the key code 229 tells (WebKit bug 165004).
 */
export const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229;

const ARROW_PATH = "M11 20V7.8l-5 5L4.6 11.4 12 4l7.4 7.4-1.4 1.4-5-5V20h-2Z";
const MAX_HEIGHT = 132;
/** The counter shows from here on. */
const NEAR_LIMIT = TEXT_LIMIT - 200;
/** The check often takes less than a second. The link to Cloudflare has to be there long enough to be read and used. */
const NOTICE_MS = 5000;
const TURNSTILE_PRIVACY = "https://www.cloudflare.com/turnstile-privacy-policy/";

/** The message field and its send button, and above them why a message has to wait. */
export const createComposer = ({ send, typing, say, onCheck, above, before }: ComposerOptions): Composer => {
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
    glyph(ARROW_PATH),
  ]);
  const hint = h("p", { className: "hint" });
  const counter = h("p", { className: "hint", attrs: { id: "counter" } });
  const box = h("div", { className: "composer-box" }, [...before, field, button]);
  const form = h("form", { className: "composer" }, [above, hint, counter, box]);
  const check = h("p", { className: "foot check" });
  hint.hidden = counter.hidden = check.hidden = true;

  /** Characters as the API counts them, not UTF-16 units. */
  const extra = () => [...field.value.trim()].length - TEXT_LIMIT;

  const draw = () => {
    button.disabled = !field.value.trim();
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, MAX_HEIGHT)}px`;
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
  let noticeUntil = 0;
  let hasNotice = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let countdown: ReturnType<typeof setInterval> | undefined;
  const drawHint = () => {
    const wait = limitedUntil ? Math.ceil((limitedUntil - Date.now()) / 1000) : 0;
    const hadNotice = hasNotice;
    hasNotice = isVerifying || Date.now() < noticeUntil || (hadNotice && check.matches(":focus-within"));
    if (hasNotice && !hadNotice) {
      check.replaceChildren(
        h("span", { text: APP_TEXT.verifying }),
        h("a", {
          attrs: { href: TURNSTILE_PRIVACY, target: "_blank", rel: "noopener noreferrer" },
          text: APP_TEXT.turnstilePrivacy,
        }),
      );
    }
    check.hidden = !hasNotice;
    if (hasNotice !== hadNotice) onCheck(hasNotice);
    hint.textContent = !hasNotice && wait > 0 ? APP_TEXT.limited(wait) : "";
    hint.hidden = !hint.textContent;
  };

  // Somebody was on the link when its time was over
  check.addEventListener("focusout", () => setTimeout(drawHint));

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
    check,
    destroy() {
      clearTimeout(noticeTimer);
      clearInterval(countdown);
    },
    focus: () => field.focus(),
    update(nextVerifying, nextLimit) {
      if (nextVerifying === isVerifying && nextLimit === limitedUntil) return;
      if (nextVerifying && !isVerifying) {
        say(APP_TEXT.verifying);
        noticeUntil = Date.now() + NOTICE_MS;
        // Timers can be a moment early
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(drawHint, NOTICE_MS + 50);
      }
      const isNewLimit = nextLimit !== null && nextLimit !== limitedUntil;
      isVerifying = nextVerifying;
      limitedUntil = nextLimit;
      clearInterval(countdown);
      if (limitedUntil) countdown = setInterval(drawHint, 1000);
      drawHint();
      // Once, not every second
      if (isNewLimit && !hasNotice) say(hint.textContent);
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
