import { h } from "../../core/dom";
import { createActions, visibleItems } from "../actions";
import type { WebChatFrame, WebChatPanel } from "../app-interface";
import type { Features } from "../contract/features";
import type { ChatItem, Conversation, ConversationState } from "../conversation";
import { CLOSE_PATH, DOWN_PATH } from "../icons";
import type { Media } from "../media";
import { createPalette } from "../palette";
import type { WebChatSettings } from "../settings";
import { APP_TEXT } from "../strings";
import { createAnnouncer } from "./announcer";
import { handleCalendarKey } from "./calendar-view";
import { createComposer, isComposing } from "./composer";
import { createConfirm } from "./confirm";
import { createContent } from "./content";
import { formatted } from "./format";
import { createMessageList } from "./messages";
import { createNews } from "./news";
import { createNotices } from "./notices";
import { createOverlay } from "./overlay";
import { createReactions } from "./reactions";
import { createScroller } from "./scroller";
import type { Sound } from "./sound";
import type { Status } from "./status";
import { statusOf } from "./status";
import { createTools } from "./tools";
import { activeIn, button, glyph, iconButton, NEW_TAB, newTabNote, trapTab } from "./ui";
import { createUploadList } from "./upload-list";
import { followVisualViewport, PHONE_QUERY } from "./viewport";
import { websiteIsDark } from "./website";

const newTabLink = (className: string, label: string, href: string) =>
  h("a", { className, attrs: { href, ...NEW_TAB } }, [h("span", { text: label }), newTabNote()]);

const OPEN_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

/** What the chat can do besides text. */
export interface Extras {
  media: Media;
  /** What the business switched on. */
  features: Features;
  /** `navigator.geolocation`: not every browser has it. */
  geolocation?: Pick<Geolocation, "getCurrentPosition">;
}

/** Draws the conversation into the loader's frame, hidden until `open`. */
export const mountPanel = (
  frame: WebChatFrame,
  settings: WebChatSettings,
  conversation: Conversation,
  sound: Sound,
  { media, features, geolocation }: Extras,
): WebChatPanel => {
  let isOpen = false;
  let openAnim: Animation | null = null;
  const announcer = createAnnouncer();
  const { say } = announcer;
  // Business text is in the language of the page, as far as anyone knows; ours is English
  const business = { lang: document.documentElement.lang, dir: "auto" };
  const whatsappLink = (className: string) =>
    settings.whatsappUrl ? newTabLink(className, APP_TEXT.whatsapp, settings.whatsappUrl) : null;
  const present = (nodes: (HTMLElement | null)[]) => nodes.filter((node) => node !== null);

  // Top line: business name (with picture if set) and close
  const name = h("h2", { className: "name", attrs: { id: "name", ...business }, text: settings.name });
  const closeButton = iconButton("icon-button close", APP_TEXT.close, CLOSE_PATH, () => frame.requestClose());
  // No <header>: outside an article or section that is a landmark of the whole page
  const header = h("div", { className: "header" }, [name, closeButton]);
  let pictureShown = false;
  /** Not before the chat is opened: for a Visitor who comes back, the app is loaded on every page. */
  const showPicture = () => {
    if (!settings.avatarUrl || pictureShown) return;
    pictureShown = true;
    const image = h("img", {
      className: "logo",
      attrs: { src: settings.avatarUrl, alt: "", referrerpolicy: "no-referrer" },
    });
    image.addEventListener("error", () => image.remove(), { once: true });
    name.before(image);
  };
  const strip = h("p", { className: "strip" });

  /** The conversation that the reset question is about. In the moment of the first send it has no name yet. */
  let askedFor: { id: string | null; first?: string } = { id: null };
  const isAskedFor = () => {
    const id = conversation.id();
    if (askedFor.id || !id) return askedFor.id === id;
    return conversation.getState().items.some(({ key }) => key === askedFor.first);
  };
  const newChatItem = button("menu-item", APP_TEXT.newChat, () => {
    askedFor = { id: conversation.id(), first: conversation.getState().items[0]?.key };
    confirm.open();
  });
  const soundItem = h("button", { className: "menu-item", attrs: { type: "button", role: "menuitemcheckbox" } }, [
    h("span", { text: APP_TEXT.sound }),
    h("span", { className: "switch" }),
  ]);
  const drawSound = () => soundItem.setAttribute("aria-checked", String(!sound.isMuted()));
  soundItem.addEventListener("click", () => {
    sound.setMuted(!sound.isMuted());
    drawSound();
  });

  // Conversation
  const welcome = h("div", { className: "welcome bubble", attrs: { id: "welcome", ...business } }, [
    ...formatted(settings.welcomeMessage),
  ]);
  const intro = h("div", { className: "intro" }, [welcome]);
  let starterUsed = false;
  const starters = settings.starters.map((label) => {
    const starter = button("starter", "", () => {
      // A second tap while the first message is on its way would start with two
      if (starter.getAttribute("aria-disabled") !== "true" && send(label)) {
        starterUsed = true;
        focusHome();
      }
    });
    starter.lang = business.lang;
    starter.dir = business.dir;
    starter.append(h("span", { text: label }));
    return starter;
  });
  const starterGroup = h(
    "div",
    { className: "starters", attrs: { role: "group", "aria-label": APP_TEXT.starters } },
    starters,
  );
  const loading = h("p", { className: "loading-chat", text: APP_TEXT.loadingChat });
  const older = button("text-button older", "", () => conversation.loadOlder());
  const actions = createActions(conversation);
  const reactions = createReactions({ actions, say });
  /** A picture, on the whole screen. */
  const viewer = createOverlay({
    region: announcer.region(),
    behind: () => panel,
    focusHome: () => focusHome(),
    onClosed: () => scroller.uncovered(),
  });
  const list = createMessageList({
    render: createContent({ files: media.files, actions, viewer, getState: conversation.getState, say }),
    reactions,
    say,
    remove: (key) => conversation.discard(key),
    businessName: settings.name,
    whatsapp: () => whatsappLink("text-button"),
    retry: (key) => conversation.retry(key),
    edit({ key, content }: ChatItem) {
      if (content.type === "text") composer.restore(content.text);
      conversation.discard(key);
      focusHome();
    },
  });
  const typing = h("p", { className: "typing", attrs: { dir: "ltr" } }, [
    h("bdi", { text: settings.name }),
    document.createTextNode(APP_TEXT.typing),
  ]);
  const notices = createNotices({
    settings,
    business,
    conversation,
    whatsapp: () => whatsappLink("whatsapp-button"),
    restore: (text) => composer.restore(text),
    say: announcer.say,
  });
  const uploads = createUploadList({
    uploads: media.uploads,
    onChange: () => redraw(),
    focusHome: () => focusHome(),
    say,
  });
  // What is new is read out by the announcer
  const log = h(
    "div",
    { className: "log", attrs: { role: "log", "aria-live": "off", "aria-label": APP_TEXT.messages } },
    [list.element, uploads.element, typing, notices.element],
  );
  const room = h("div", { className: "room" });
  const inner = h("div", { className: "inner" }, [older, loading, intro, starterGroup, log, room]);
  const view = h(
    "div",
    { className: "conversation", attrs: { tabindex: "0", role: "group", "aria-label": APP_TEXT.conversation } },
    [inner],
  );
  const jumpText = h("span");
  const jump = h("button", { className: "jump", attrs: { type: "button" } }, [jumpText, glyph(DOWN_PATH)]);
  jump.addEventListener("click", () => {
    scroller.toNews();
    // The button goes away
    view.focus({ preventScroll: true });
  });

  /** @returns whether the conversation took the text. If not, the Visitor hears why. */
  const send = (text: string): boolean => {
    const { phase, isAvailable, ended, limitedUntil } = conversation.getState();
    if (phase === "outdated") announcer.say(APP_TEXT.outdated);
    else if (!ended && !isAvailable) {
      announcer.say(settings.unavailableMessage);
      conversation.checkAvailability();
    } else if (limitedUntil) {
      announcer.say(APP_TEXT.limited(Math.max(Math.ceil((limitedUntil - Date.now()) / 1000), 1)));
    } else {
      sound.allow();
      // The next chat runs already, and the notice about the last one asks nothing
      if (phase !== "welcome" && ended && !ended.drafts.length) conversation.confirmNewChat();
      // While the end of the last chat is not settled, the text joins the ones that the question is about
      return conversation.send(text) !== null || conversation.getState().ended !== null;
    }
    return false;
  };
  const tools = createTools({
    conversation,
    media,
    features,
    geolocation,
    menuItems: present([newChatItem, soundItem, whatsappLink("menu-item")]),
    onChange() {
      composer.element.hidden = tools.isOpen || !notices.closed.hidden;
      redraw();
    },
    focusHome: () => focusHome(),
    onSent: (_, pictures) => uploads.addPictures(pictures),
    say,
  });

  const attribution = settings.brandName
    ? h("span", { className: "attribution", attrs: { dir: "ltr" } }, [
        document.createTextNode(`${APP_TEXT.poweredBy} `),
        h("bdi", { text: settings.brandName }),
      ])
    : null;
  const privacy = settings.privacyUrl ? newTabLink("privacy", APP_TEXT.privacy, settings.privacyUrl) : null;
  const foot = h("p", { className: "foot" }, present([attribution, privacy]));
  const hasFoot = Boolean(attribution || privacy);
  let isCheckShown = false;
  const drawFoot = () => (foot.hidden = isCheckShown || !hasFoot);
  drawFoot();

  const composer = createComposer({
    send,
    typing: (active) => conversation.typing(active),
    say,
    onCheck(active) {
      isCheckShown = active;
      drawFoot();
    },
    above: tools.problem,
    before: tools.buttons,
  });

  const behind = () =>
    present([header, strip, view, jump, notices.closed, tools.sheet, composer.element, foot, composer.check]);
  const confirm = createConfirm({
    region: announcer.region(),
    behind,
    onConfirm() {
      if (!isAskedFor()) return focusHome();
      // A text of the chat before this one, which is still asked about, was not meant
      const { ended } = conversation.getState();
      if (ended) composer.restore(ended.drafts.join("\n"));
      conversation.reset();
      focusHome();
    },
    onCancel() {
      tools.menuButton.focus();
      scroller.uncovered();
    },
  });

  const panel = h(
    "div",
    {
      className: "panel",
      attrs: { role: "dialog", "aria-labelledby": "name", "aria-describedby": "welcome", tabindex: "-1" },
    },
    present([
      header,
      strip,
      view,
      jump,
      notices.closed,
      tools.sheet,
      composer.element,
      foot,
      composer.check,
      confirm.element,
      announcer.region(),
    ]),
  );
  panel.hidden = true;

  const applyPalette = (isDark: boolean) => {
    const palette = createPalette(
      settings.primaryColor,
      isDark,
      settings.visitorBubbleColor,
      settings.businessBubbleColor,
    );
    for (const { style } of [panel, viewer.element]) {
      style.colorScheme = isDark ? "dark" : "light";
      for (const [token, value] of Object.entries(palette)) style.setProperty(`--${token}`, value);
    }
  };

  panel.addEventListener("click", tools.clicked);
  const clicked = (event: Event) => {
    if (event.composedPath().includes(panel)) reactions.clicked(event);
    else reactions.close();
  };

  // Beside the panel, which is inert while a picture covers it
  frame.container.append(panel, viewer.element);

  // Full screen on a phone: the page behind is out of reach, for the eye, the keyboard and a screen reader alike
  const phone = window.matchMedia(PHONE_QUERY);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const setModal = () => panel.setAttribute("aria-modal", String(phone.matches));
  phone.addEventListener("change", setModal);
  setModal();
  const stopViewport = followVisualViewport(panel, phone);

  const activeElement = () => activeIn(panel);
  /** Where focus goes when what had it is gone. On a phone the message field would bring up the keyboard. */
  const focusHome = (touchTarget: HTMLElement = view) => {
    if (!notices.closed.hidden) notices.closed.querySelector("button")!.focus();
    else if (tools.isOpen) tools.focus();
    else if (phone.matches || window.matchMedia("(pointer: coarse)").matches)
      touchTarget.focus({ preventScroll: true });
    else composer.focus();
  };

  const scroller = createScroller({
    view,
    list,
    room,
    conversation,
    isInSight: () => isOpen && !confirm.isOpen && !viewer.isOpen,
    onMove: () => drawJump(),
  });
  const drawJump = () => {
    jump.hidden = !scroller.hasNewsBelow();
    jumpText.textContent = APP_TEXT.newMessages(conversation.getState().unreadCount);
  };

  const news = createNews({ businessName: settings.name, list, say: announcer.say });

  /** While older messages load: the first message so far. */
  let firstBefore: string | null = null;
  let hasOlderFailed = false;
  const drawOlder = ({ items, hasOlder, isLoadingOlder }: ConversationState) => {
    const first = items[0]?.key ?? null;
    if (isLoadingOlder && !firstBefore) {
      hasOlderFailed = false;
      announcer.say(APP_TEXT.loadingOlder);
      firstBefore = first;
    } else if (!isLoadingOlder && firstBefore) {
      hasOlderFailed = hasOlder && first === firstBefore;
      // Without any, another conversation is here by now
      if (first) announcer.say(hasOlderFailed ? APP_TEXT.olderFailed : APP_TEXT.olderLoaded);
      firstBefore = null;
    }
    older.hidden = !hasOlder;
    older.textContent = isLoadingOlder ? APP_TEXT.loadingOlder : hasOlderFailed ? APP_TEXT.olderFailed : APP_TEXT.older;
  };

  /** The welcome is the first message: it shows when nothing older is missing above it. */
  let isIntroShown = false;
  const drawConversation = (state: ConversationState, status: Status | null) => {
    const { phase, items, hasOlder } = state;
    if (phase !== "loading") isIntroShown = !hasOlder;
    intro.hidden = !isIntroShown;
    intro.classList.toggle(
      "past",
      items.some(({ sender }) => sender === "visitor"),
    );
    panel.classList.toggle("fresh", !items.length);
    starterGroup.hidden = phase !== "welcome" || !starters.length;
    const isStarting = items.some(({ status }) => status === "sending");
    for (const button of starters) button.setAttribute("aria-disabled", String(isStarting));
    loading.hidden = phase !== "loading" || items.length > 0;
    drawOlder(state);
    list.update(items, phase !== "outdated");
    typing.hidden = !state.businessTyping;
    const hasNewUploads = uploads.update();
    return { mustSee: notices.update(state, status) || hasNewUploads };
  };

  let stripText = "";
  /** The Visitor was told, and hears when it is over. */
  let isCutOff = false;
  const drawStrip = ({ isOnline, connection }: ConversationState, status: Status | null) => {
    const text = status === "offline" || status === "reconnecting" ? APP_TEXT[status] : "";
    if (text !== stripText) {
      stripText = strip.textContent = text;
      strip.hidden = !text;
      if (text) announcer.say(text);
    }
    if (text) isCutOff = true;
    else if (isCutOff && isOnline && connection !== "connecting" && connection !== "reconnecting") {
      isCutOff = false;
      announcer.say(APP_TEXT.connected);
    }
  };

  /** The first loader cannot take the chat away. It moves focus to its launcher, also from a field of the page. */
  const closeOnly = () => {
    if (!isOpen) return;
    const isElsewhere = !activeElement();
    const field = document.activeElement;
    frame.requestClose();
    if (isElsewhere && field instanceof HTMLElement) field.focus({ preventScroll: true });
  };

  let destroyed = false;
  let isDrawing = false;
  const draw = () => {
    if (destroyed) return;
    isDrawing = false;
    // A reaction on its way shows at its message
    const state = { ...conversation.getState(), items: visibleItems(conversation.getState()) };
    if (state.phase === "hidden") {
      destroy();
      if (frame.remove) frame.remove();
      else closeOnly();
      return;
    }
    frame.setUnread?.(state.unreadCount);
    if (!isOpen) return;

    if (confirm.isOpen && !isAskedFor()) confirm.close();
    const focus = activeElement();
    const hadStarters = !starterGroup.hidden;
    const status = statusOf(state);
    scroller.update(state, () => drawConversation(state, status));
    drawJump();
    newChatItem.hidden = state.phase === "welcome" && !state.items.length;
    soundItem.hidden = state.phase === "welcome";
    tools.update(state);
    if (!notices.closed.hidden) tools.close();
    tools.sheet.hidden = !tools.isOpen || !notices.closed.hidden;
    composer.element.hidden = tools.isOpen || !notices.closed.hidden;
    composer.update(state.isVerifying, status === "limited" ? state.limitedUntil : null);
    drawStrip(state, status);
    news.update(state);
    // Drawing can have moved focus itself, such as back from a list that closed
    const now = activeElement();
    // The last older messages are here: they are what the Visitor went for
    if (focus === older && older.hidden) view.focus({ preventScroll: true });
    else if (
      (focus && (!now || (panel.contains(now) && now.closest("[hidden]")))) ||
      (starterUsed && hadStarters && starterGroup.hidden && (!now || now === panel || now === view))
    )
      focusHome();
    if (starterGroup.hidden) starterUsed = false;
  };
  // Several changes often come at once
  const redraw = () => {
    if (!isDrawing) queueMicrotask(draw);
    isDrawing = true;
  };
  conversation.subscribe(redraw);
  actions.subscribe(redraw);
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener("click", clicked);
    openAnim?.cancel();
    phone.removeEventListener("change", setModal);
    stopViewport?.();
    list.pause();
    list.update([], false);
    for (const part of [scroller, composer, notices, tools, uploads, actions, media, conversation]) part.destroy();
    announcer.clear();
  };
  drawSound();
  strip.hidden = jump.hidden = true;
  draw();

  /** Keeps Tab inside the chat while it covers the whole screen. */
  const keepFocus = (event: KeyboardEvent) =>
    trapTab(panel, "a[href], button, input, textarea, video, [tabindex='0']", event, true);

  const openMotion = (from?: DOMRect) => {
    openAnim?.cancel();
    openAnim = null;
    if (reduced.matches || typeof panel.animate !== "function") return;
    let frames: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
    let duration = 200;
    let easing = "ease-out";
    if (from && from.width > 0 && from.height > 0) {
      const box = panel.getBoundingClientRect();
      const inset = [from.top - box.top, box.right - from.right, box.bottom - from.bottom, from.left - box.left]
        .map((n) => `${Math.max(0, n)}px`)
        .join(" ");
      const r = phone.matches ? "0" : frame.container.dataset.side === "left" ? "0 28px 0 0" : "28px 0 0 0";
      frames = [
        { clipPath: `inset(${inset} round ${r})`, backgroundColor: "var(--solid)" },
        { clipPath: `inset(0 round ${r})`, backgroundColor: "var(--ground)" },
      ];
      duration = 420;
      easing = OPEN_EASING;
    }
    openAnim = panel.animate(frames, { duration, easing });
    openAnim.finished?.catch(() => {});
  };

  return {
    open(takeFocus, from) {
      applyPalette(settings.colorScheme === "auto" ? websiteIsDark() : settings.colorScheme === "dark");
      document.addEventListener("click", clicked);
      panel.hidden = false;
      isOpen = true;
      showPicture();
      scroller.opened();
      // Another tab may have switched it
      drawSound();
      if (conversation.getState().phase !== "welcome") sound.allow();
      conversation.open();
      draw();
      openMotion(from);
      if (!takeFocus) return;
      // On a phone the message field would bring up the keyboard, over the welcome and the starters
      focusHome(panel);
    },
    hide() {
      document.removeEventListener("click", clicked);
      isOpen = false;
      openAnim?.cancel();
      openAnim = null;
      for (const part of [confirm, viewer, reactions, tools]) part.close();
      list.pause();
      // Loading older messages ends here, and that is no failure
      firstBefore = null;
      panel.hidden = true;
      announcer.clear();
      conversation.minimise();
    },
    reattached: () => scroller.restore(),
    unmount: () => destroy(),
    handleKey(event) {
      if ([viewer, confirm, tools, reactions, composer].some((part) => part.handleKey(event))) return;
      if (handleCalendarKey(event)) return;
      if (event.key === "Escape" && !isComposing(event)) {
        event.preventDefault();
        frame.requestClose();
      } else if (event.key === "Tab" && phone.matches) keepFocus(event);
    },
  };
};
