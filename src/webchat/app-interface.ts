/**
 * What the loader (`chat.js`) and the app (`app.js`) know about each other. Browsers cache both for an hour, so for a
 * while after a release one can meet the other's previous version: keep this small, and only add to it. What was added
 * later is optional, and each side does without it. A change that an older counterpart cannot handle needs a `mountV2`
 * next to `mountV1`. `tests/browser/versions.spec.ts` pairs each side with the oldest other one.
 */
export interface WebChatFrame {
  /**
   * Element inside the shadow root to render into. `data-side` is `left` or `right`, and `dir` comes from the page.
   */
  container: HTMLElement;
  /** Adds a stylesheet to the shadow root. */
  addStyles(css: string): void;
  /** `payload` of GET /settings exactly as received, so each file reads it with its own contract code. */
  settings: unknown;
  /** Asks the loader to close the chat: the loader hides it and returns focus to the launcher. */
  requestClose(): void;

  // Added with the conversation

  /** Which API and which business. Without it the app reads the script tag itself. */
  embed?: { widgetKey: string; apiBase: string };
  /** How many messages the Visitor has not seen, for the launcher. */
  setUnread?(count: number): void;
  /**
   * Added later: whether the chat takes nothing from this Visitor, who has no conversation yet, and offers no other way
   * to write. Then a WhatsApp widget of the page is better for them.
   */
  setClosed?(isClosed: boolean): void;
  /** Web chat is not for this page any more: takes all of it away. */
  remove?(): void;
}

export interface WebChatPanel {
  /**
   * Shows the chat. Moves focus into it if `takeFocus`: not when the Visitor has gone on to another field meanwhile.
   * `from` was added later: the place of the launcher on the screen, out of which the chat unfolds. Without it the chat
   * just appears.
   */
  open(takeFocus: boolean, from?: DOMRect): void;
  hide(): void;
  /** Every key event from inside the chat. The loader stops it from reaching the page, and hands it over here. */
  handleKey(event: KeyboardEvent): void;

  // Added with the conversation

  /** The page took the chat out and it was put back: scroll positions are lost. */
  reattached?(): void;
  /** The page has taken the chat out for good: ends every connection. Nothing is called after this. */
  unmount?(): void;
}

export interface WebChatApp {
  mountV1(frame: WebChatFrame): WebChatPanel;
}
