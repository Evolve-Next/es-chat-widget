import { h, icon } from "../../core/dom";
import { WHATSAPP_PATH } from "../../core/icons";
import type { WebChatFrame, WebChatPanel } from "../app-interface";
import { paint } from "../colour";
import { CHAT_PATH, CLOSE_PATH } from "../icons";
import type { WebChatSettings } from "../settings";
import { DEFAULT_SETTINGS } from "../settings";
import { APP_TEXT } from "../strings";
import styles from "./app.scss?inline";
import { createComposer, isComposing } from "./composer";
import { formatted } from "./format";
import { createMenu } from "./menu";
import { followVisualViewport, PHONE_QUERY } from "./viewport";

/** What the chat can do with a text. The seam that ticket W2 fills with the conversation API. */
export interface ChatActions {
  /** Sends a text the Visitor typed, or the label of a starter they chose. */
  sendText(text: string): Promise<"accepted" | "refused">;
}

const newTabLink = (className: string, label: string, href: string, children: Node[] = []) =>
  h("a", { className, attrs: { href, target: "_blank", rel: "noopener noreferrer" } }, [
    ...children,
    h("span", { text: label }),
    h("span", { className: "sr-only", text: ` (${APP_TEXT.newTab})` }),
  ]);

/** Draws the chat into the loader's frame, hidden until `open`. */
export const mountPanel = (frame: WebChatFrame, settings: WebChatSettings, actions: ChatActions): WebChatPanel => {
  // Business text is in the language of the page, as far as anyone knows; ours is English
  const business = { lang: document.documentElement.lang, dir: "auto" };
  const whatsappLink = (className: string) =>
    settings.whatsappUrl
      ? newTabLink(className, APP_TEXT.whatsapp, settings.whatsappUrl, [
          icon(WHATSAPP_PATH, "0 0 24 24", "currentColor"),
        ])
      : null;
  const present = (nodes: (HTMLElement | null)[]) => nodes.filter((node) => node !== null);

  // Header
  const avatar = h("div", { className: "avatar" }, [icon(CHAT_PATH, "0 0 24 24", "currentColor")]);
  if (settings.avatarUrl) {
    const image = h("img", { attrs: { src: settings.avatarUrl, alt: "", referrerpolicy: "no-referrer" } });
    image.addEventListener("error", () => image.remove(), { once: true });
    avatar.append(image);
  }
  const menuItems = present([
    whatsappLink("menu-item"),
    settings.privacyUrl ? newTabLink("menu-item", APP_TEXT.privacy, settings.privacyUrl) : null,
  ]);
  const menu = menuItems.length ? createMenu(menuItems) : null;
  const closeButton = h(
    "button",
    { className: "icon-button", attrs: { type: "button", "aria-label": APP_TEXT.close } },
    [icon(CLOSE_PATH, "0 0 24 24", "currentColor")],
  );
  closeButton.addEventListener("click", () => frame.requestClose());
  // No <header>: outside an article or section that is a landmark of the whole page
  const header = h(
    "div",
    { className: "header" },
    present([
      avatar,
      h("h2", { className: "name", attrs: { id: "name", ...business }, text: settings.name }),
      menu?.element ?? null,
      closeButton,
    ]),
  );

  // Conversation
  const starters = settings.starters.map((label) => {
    const button = h("button", { className: "starter", attrs: { type: "button", ...business }, text: label });
    button.addEventListener("click", () => void submit(label));
    return button;
  });
  const starterGroup = h(
    "div",
    { className: "starters", attrs: { role: "group", "aria-label": APP_TEXT.starters } },
    starters,
  );
  starterGroup.hidden = starters.length === 0;
  // Additions are read out: messages (W2), and the notice that the chat is unavailable
  const log = h("div", { className: "log", attrs: { role: "log", "aria-label": APP_TEXT.messages } });
  const conversation = h(
    "div",
    { className: "conversation", attrs: { tabindex: "0", role: "group", "aria-label": APP_TEXT.conversation } },
    present([
      h("div", { className: "bubble", attrs: { id: "welcome", ...business } }, formatted(settings.welcomeMessage)),
      settings.privacyUrl ? newTabLink("privacy", APP_TEXT.privacy, settings.privacyUrl) : null,
      starterGroup,
      log,
    ]),
  );

  let unavailable: HTMLElement | null = null;
  const setUnavailable = (isUnavailable: boolean) => {
    unavailable?.remove();
    unavailable = null;
    if (!isUnavailable) return;
    unavailable = h(
      "div",
      { className: "unavailable" },
      present([h("p", { attrs: business }, formatted(settings.unavailableMessage)), whatsappLink("whatsapp-button")]),
    );
    log.append(unavailable);
    conversation.scrollTop = conversation.scrollHeight;
  };

  let submitting = false;
  /** @returns whether the text was accepted. If not, the chat says that it is unavailable. */
  const submit = async (text: string): Promise<boolean> => {
    if (submitting) return false;
    submitting = true;
    const result = await actions.sendText(text).catch(() => "refused" as const);
    submitting = false;
    const accepted = result === "accepted";
    setUnavailable(!accepted);
    if (accepted && !starterGroup.hidden) {
      const hadFocus = starterGroup.contains((starterGroup.getRootNode() as ShadowRoot).activeElement);
      starterGroup.hidden = true;
      if (hadFocus) composer.focus();
    }
    return accepted;
  };
  const composer = createComposer(submit);

  const panel = h(
    "div",
    {
      className: "panel",
      attrs: { role: "dialog", "aria-labelledby": "name", "aria-describedby": "welcome", tabindex: "-1" },
    },
    present([
      header,
      conversation,
      composer.element,
      settings.brandName
        ? h("p", { className: "attribution", attrs: { dir: "ltr" } }, [
            document.createTextNode(`${APP_TEXT.poweredBy} `),
            h("bdi", { text: settings.brandName }),
          ])
        : null,
    ]),
  );
  panel.hidden = true;

  const primary = paint(settings.primaryColor, DEFAULT_SETTINGS.primaryColor);
  const bubble = paint(settings.businessBubbleColor, DEFAULT_SETTINGS.businessBubbleColor);
  for (const [name, value] of Object.entries({
    "--primary": primary.background,
    "--on-primary": primary.text,
    "--accent": primary.onWhite,
    "--bubble": bubble.background,
    "--on-bubble": bubble.text,
  })) {
    panel.style.setProperty(name, value);
  }

  panel.addEventListener("click", (event) => {
    if (menu && !event.composedPath().includes(menu.element)) menu.close();
  });

  frame.addStyles(styles);
  frame.container.append(panel);

  // Full screen on a phone: the page behind is out of reach, for the eye, the keyboard and a screen reader alike
  const phone = window.matchMedia(PHONE_QUERY);
  const setModal = () => panel.setAttribute("aria-modal", String(phone.matches));
  phone.addEventListener("change", setModal);
  setModal();
  followVisualViewport(panel, phone);

  /** Keeps Tab inside the chat while it covers the whole screen. */
  const keepFocus = (event: KeyboardEvent) => {
    const stops = [...panel.querySelectorAll<HTMLElement>("a[href], button, textarea, [tabindex='0']")].filter(
      (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
    );
    // Not the event's target: the menu may just have closed and moved focus to its button
    const target = (panel.getRootNode() as ShadowRoot).activeElement;
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (target !== edge && target !== panel) return;
    if (target === panel && !event.shiftKey) return;
    event.preventDefault();
    (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
  };

  return {
    open(takeFocus) {
      panel.hidden = false;
      if (!takeFocus) return;
      // On a phone the message field would bring up the keyboard, over the welcome and the starters
      if (phone.matches || window.matchMedia("(pointer: coarse)").matches) panel.focus();
      else composer.focus();
    },
    hide() {
      menu?.close();
      panel.hidden = true;
    },
    handleKey(event) {
      if (menu?.handleKey(event) || composer.handleKey(event)) return;
      if (event.key === "Escape" && !isComposing(event)) {
        event.preventDefault();
        frame.requestClose();
      } else if (event.key === "Tab" && phone.matches) keepFocus(event);
    },
  };
};
