/**
 * What a Visitor can send besides text: the buttons beside the message field, and the sheet that takes its place until a
 * file, a voice note or a location is on its way.
 */
import { h } from "../../core/dom";
import type { LocationShare } from "../actions";
import { createLocation, locationProblem } from "../actions";
import type { Features } from "../contract/features";
import type { Conversation, ConversationState } from "../conversation";
import { CLOSE_PATH, MIC_PATH, PLUS_PATH } from "../icons";
import type { Media } from "../media";
import { uploadProblem, voiceProblem } from "../media";
import { APP_TEXT } from "../strings";
import { createLocationSheet } from "./location-sheet";
import { createMenu } from "./menu";
import { createRecorder } from "./recorder";
import { createTray } from "./tray";
import { activeIn, button, iconButton } from "./ui";

export interface Tools {
  /** Before the message field. The menu joins them when it has something to offer. */
  buttons: HTMLElement[];
  /** The "+" button that opens the chat menu. */
  menuButton: HTMLElement;
  /** Why the last file, voice note or location did not work. Above the message field. */
  problem: HTMLElement;
  /** Instead of the message field, while `isOpen`. */
  sheet: HTMLElement;
  readonly isOpen: boolean;
  /** Moves focus into the sheet. */
  focus(): void;
  /** What the Visitor can send may have changed. */
  update(state: ConversationState): void;
  clicked(event: Event): void;
  /** The chat is minimised. The sheet stays as it is, and is silent. */
  close(): void;
  /** @returns true when a menu used the key */
  handleKey(event: KeyboardEvent): boolean;
  destroy(): void;
}

export interface ToolsOptions {
  conversation: Conversation;
  media: Media;
  features: Features;
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined;
  /** Extra items in the "+" menu (start new chat, sound, Continue on WhatsApp). */
  menuItems: HTMLElement[];
  /** The sheet opened or closed. */
  onChange(): void;
  /** The sheet closed: back to the message field. */
  focusHome(): void;
  onSent(keys: string[], pictures: Map<string, string>): void;
  say(text: string): void;
}

export const createTools = (options: ToolsOptions): Tools => {
  const { conversation, media, features, say } = options;
  const { uploads, voice } = media;
  const location: LocationShare = createLocation({
    chat: conversation,
    isEnabled: features.location,
    geolocation: options.geolocation,
  });

  const fileItem = button("menu-item", APP_TEXT.attachFile, () => {
    tell("");
    tray.browse();
  });
  const locationItem = button("menu-item", APP_TEXT.location, () => {
    tell("");
    location.ask();
  });
  const menu = createMenu([fileItem, locationItem, ...options.menuItems], {
    id: "menu",
    label: APP_TEXT.menu,
    path: PLUS_PATH,
  });
  const microphone = iconButton("icon-button", APP_TEXT.recordVoice, MIC_PATH, () => {
    tell("");
    voice.start();
  });
  microphone.hidden = true;

  const problemText = h("span");
  const dismiss = iconButton("icon-button", APP_TEXT.closeProblem, CLOSE_PATH, () => {
    tell("");
    options.focusHome();
  });
  const problem = h("div", { className: "problem" }, [problemText, dismiss]);
  problem.hidden = true;
  /** Shows and says what went wrong last, until the Visitor has read it or starts something else. Empty: nothing. */
  const tell = (text: string) => {
    problemText.textContent = text;
    problem.hidden = !text;
    if (text) say(text);
  };

  /** Why what is in the sheet cannot go now. */
  const sheetProblem = h("p", { className: "sheet-problem" });
  const sheet = h("div", { className: "sheet-place" }, [sheetProblem]);
  sheet.hidden = true;
  /** The secret of the conversation that the files in the tray were picked for. */
  let owner: string | null = null;
  const isSameChat = () => conversation.secret() === owner;
  let isReady = false;
  /** One of the three, or none. */
  let shown: { element: HTMLElement; focus(): void } | null = null;
  const change = () => {
    // While they are being made, nothing is open
    if (!isReady) return;
    const parts = [tray, recorder, locationSheet];
    const next = parts.find(({ isOpen }) => isOpen) ?? null;
    const active = activeIn(sheet);
    // Also focus that got lost while the content of the sheet changed, but not focus in a field of the page
    const isLost = !active && (!document.activeElement || document.activeElement === document.body);
    const hadFocus = isLost || sheet.contains(active) || active === microphone || menu.element.contains(active);
    const wasOpen = shown !== null;
    shown = next;
    if (next) tell("");
    if (next === tray && !wasOpen) owner = conversation.secret();
    for (const part of parts) part.element.hidden = part !== next;
    sheet.hidden = !next;
    sheetProblem.hidden = true;
    options.onChange();
    if (!hadFocus || !(wasOpen || next)) return;
    if (next) next.focus();
    else options.focusHome();
  };
  const stuck = (text: string) => () => {
    sheetProblem.textContent = text;
    sheetProblem.hidden = false;
    say(text);
    // It may be on again, or the chat may have ended
    conversation.checkAvailability();
  };

  const tray = createTray({
    uploads,
    isSameChat,
    onLost: () => tell(APP_TEXT.filesNotSent),
    onSent: options.onSent,
    onToggle: change,
    say,
  });
  const recorder = createRecorder({
    voice,
    onChange: change,
    onLost: () => tell(APP_TEXT.recordingNotSent),
    onStuck: stuck(voiceProblem("disabled")),
    say,
  });
  const locationSheet = createLocationSheet({
    location,
    onChange: change,
    onStuck: stuck(locationProblem("disabled")),
    say,
  });
  sheet.append(tray.element, recorder.element, locationSheet.element);
  isReady = true;
  // After the sheets, which have closed by then
  const stop = voice.subscribe((now) => now.phase === "refused" && tell(voiceProblem(now.reason)));
  location.subscribe((now) => now.phase === "refused" && tell(locationProblem(now.reason)));
  for (const part of [tray, recorder, locationSheet]) part.element.hidden = true;

  /** The secret of the conversation that the note is about. */
  let noted = conversation.secret();
  /** Takes away a note that is not true any more. */
  const reviewNote = (canUpload: boolean) => {
    const secret = conversation.secret();
    const isOther = secret !== noted;
    noted = secret;
    const note = problemText.textContent;
    // What went down with the last chat is news in the next one
    const isLoss = note === APP_TEXT.filesNotSent || note === APP_TEXT.recordingNotSent;
    if ((isOther && !isLoss) || (canUpload && note === uploadProblem("UPLOADS_DISABLED"))) tell("");
  };

  return {
    buttons: [microphone],
    menuButton: menu.button,
    problem,
    sheet,
    get isOpen() {
      return shown !== null;
    },
    focus: () => shown?.focus(),
    update({ phase, ended, capabilities }) {
      const isActive = phase === "active" && !ended;
      const canUpload = isActive && uploads.getState().isAllowed;
      fileItem.hidden = !canUpload;
      locationItem.hidden = !(isActive && features.location && capabilities.canSend);
      if (!menu.hasItems()) {
        menu.close();
        menu.element.remove();
      } else if (!menu.element.isConnected) microphone.before(menu.element);
      microphone.hidden = !(canUpload && features.voice);
      reviewNote(canUpload);
      if (!tray.isOpen) return;
      const isOurs = isActive && isSameChat();
      if (canUpload && isOurs) return;
      tray.close();
      tell(isOurs ? uploadProblem("UPLOADS_DISABLED") : APP_TEXT.filesNotSent);
    },
    clicked(event) {
      if (!event.composedPath().includes(menu.element)) menu.close();
    },
    close() {
      menu.close();
      recorder.pause();
    },
    handleKey: menu.handleKey,
    destroy() {
      stop();
      recorder.destroy();
      location.destroy();
      tray.close();
    },
  };
};
