/**
 * What the loader (`chat.js`) and the app (`app.js`) know about each other. Browsers cache both for an hour, so for a
 * while after a release one can meet the other's previous version: keep this small, and only add to it. A change that an
 * older counterpart cannot handle needs a `mountV2` next to `mountV1`.
 */
export interface WebChatFrame {
  /**
   * Element inside the shadow root to render into. `data-side` is `left` or `right`, `dir` comes from the page, and the
   * CSS variable `--raise` is how far to stay above the normal bottom edge to clear the WhatsApp widget.
   */
  container: HTMLElement;
  /** Adds a stylesheet to the shadow root. */
  addStyles(css: string): void;
  /** `payload` of GET /settings exactly as received, so each file reads it with its own contract code. */
  settings: unknown;
  /** Asks the loader to close the chat: the loader hides it and returns focus to the launcher. */
  requestClose(): void;
}

export interface WebChatPanel {
  /** Shows the chat. Moves focus into it if `takeFocus`: not when the Visitor has gone on to another field meanwhile. */
  open(takeFocus: boolean): void;
  hide(): void;
  /** Every key event from inside the chat. The loader stops it from reaching the page, and hands it over here. */
  handleKey(event: KeyboardEvent): void;
}

export interface WebChatApp {
  mountV1(frame: WebChatFrame): WebChatPanel;
}
