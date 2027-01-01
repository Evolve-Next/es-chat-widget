import type { ConversationAnswer, EventsAnswer, HistoryAnswer } from "../contract/visitor";
import type { Change, Message, Position, Side } from "./message";

/** A change that was already applied is remembered this long, in number of changes, in case it comes again. */
const REMEMBERED = 500;

/**
 * The accepted messages of one conversation in the order of the API, and the place in its stream of changes.
 *
 * Changes come from three sides that overlap: the history, pages of events, and live events. A change is applied only
 * right after the one before it; what comes too early waits in `#early`.
 */
export class Stream {
  /** Oldest first. */
  messages: Message[] = [];
  /** Cursor of the next older page of history. */
  older: string | null = null;
  /** History was loaded, so changes can be applied. */
  loaded = false;
  /** Cursor for the next page of events. Live events have no cursor: they only move `sequence`. */
  checkpoint: string | null = null;
  /** The last applied change. */
  sequence = 0;
  receipts: Record<Side, Position> = {
    business: { delivered: null, read: null },
    visitor: { delivered: null, read: null },
  };

  /** How far the Visitor read here. The API follows once a socket is there to tell it. */
  viewed: string | null = null;

  private _lastAtCheckpoint: string | null = null;
  /** New messages from before the page that was loaded, until it is clear where they belong. */
  private _prefix: Map<string, Message> | null = null;
  /** Changes since an older page was asked for, as it may not have them. */
  private _pendingChanges: ((message: Message) => Message)[] | null = null;
  private _unreadInAll = 0;
  private _newest = 0;
  private _early = new Map<number, Change>();
  private _applied = new Set<string>();

  /** Is there a change we heard of and do not have? */
  get behind(): boolean {
    return this._newest > this.sequence;
  }

  /** The place to continue from, as of GET /conversation. The history must be read after it. */
  begin(conversation: ConversationAnswer): void {
    this.loaded = false;
    this.checkpoint = conversation.eventCursor;
    this.sequence = conversation.eventSequence;
    this._lastAtCheckpoint = conversation.lastMessageId;
    this.receipts = { business: { ...conversation.receipts.business }, visitor: { ...conversation.receipts.visitor } };
    this._unreadInAll = conversation.unreadCount;
    this._dropEarly();
  }

  load({ messages, older }: HistoryAnswer): void {
    this.messages = messages;
    this.older = older;
    // More came since the checkpoint than fits on the page: the first new messages belong before it. They wait until
    // the changes reach the page, and then appear together
    this._prefix = older && this.indexOf(this._lastAtCheckpoint) < 0 ? new Map() : null;
    this.loaded = true;
  }

  get isLoadingOlder(): boolean {
    return this._pendingChanges !== null;
  }

  set isLoadingOlder(active: boolean) {
    this._pendingChanges = active ? [] : null;
  }

  addOlder({ messages, older }: HistoryAnswer): void {
    const known = new Map(this.messages.map((message) => [message.id, message]));
    for (const { id, senderName } of messages) {
      const current = known.get(id);
      if (current && current.senderName !== senderName) this._change(id, (old) => ({ ...old, senderName }));
    }
    const fresh = messages
      .filter((message) => !known.has(message.id))
      .map((message) => {
        this._prefix?.delete(message.id);
        return this._pendingChanges?.reduce((current, change) => change(current), message) ?? message;
      });
    this.messages = [...fresh, ...this.messages];
    this.older = older;
  }

  /** The API is at `sequence`. We are not there until the changes up to it are applied. */
  heardOf(sequence: number): void {
    this._newest = Math.max(this._newest, sequence);
  }

  /** @returns the changes that could be applied now: this one and what waited for it, or none */
  receive(change: Change): Change[] {
    this.heardOf(change.sequence);
    if (change.sequence > this.sequence || !this.loaded) this._early.set(change.sequence, change);
    return this._catchUp();
  }

  /**
   * Applies a page of events and moves the checkpoint.
   *
   * @returns the applied changes, or null when the page does not continue where we are: only a reload helps then
   */
  receivePage({ changes, after, hasMore }: EventsAnswer): Change[] | null {
    const applied: Change[] = [];
    for (const change of changes) {
      if (change.sequence <= this.sequence) continue;
      if (change.sequence !== this.sequence + 1) return null;
      this._apply(change);
      applied.push(change);
    }
    if (changes.length) this.checkpoint = after;
    applied.push(...this._catchUp());
    // All that happened before the page is here, and did not reach it: what waits came after it
    if (!hasMore && this._prefix) {
      this.messages = [...this.messages, ...this._prefix.values()];
      this._prefix = null;
    }
    return applied;
  }

  has(clientMessageId: string): boolean {
    return this.messages.some((message) => message.clientMessageId === clientMessageId);
  }

  indexOf(messageId: string | null): number {
    return messageId ? this.messages.findIndex((message) => message.id === messageId) : -1;
  }

  /** The last message that the other side of `side` wrote. */
  lastFor(side: Side): string | null {
    return this.messages.filter((message) => message.sender !== side).pop()?.id ?? null;
  }

  /** Moves a position forward. An older position, or one that we cannot place, changes nothing. */
  advance(side: Side, kind: keyof Position, messageId: string): boolean {
    const position = this.receipts[side];
    if (position[kind] === messageId) return false;
    const current = this.indexOf(position[kind]);
    const next = this.indexOf(messageId);
    // When neither is loaded, the later word counts: the API itself only moves positions forward
    if (next === -1 ? current !== -1 : next <= current) return false;
    position[kind] = messageId;
    return true;
  }

  /** The Visitor saw this message, and so the ones before it. Only moves forward. */
  view(messageId: string): boolean {
    if (this.indexOf(messageId) <= this._readIndex) return false;
    this.viewed = messageId;
    return true;
  }

  /** The Visitor's positions that the API does not know yet. */
  get untold(): Position {
    const delivered = this.lastFor("visitor");
    const { visitor } = this.receipts;
    return {
      delivered: this.indexOf(delivered) > this.indexOf(visitor.delivered) ? delivered : null,
      read: this.indexOf(this.viewed) > this.indexOf(visitor.read) ? this.viewed : null,
    };
  }

  /** Business messages after the Visitor's read position. */
  get unread(): number {
    const read = this._readIndex;
    const loaded = this.messages.slice(read + 1).filter((message) => message.sender === "business").length;
    // With the read position in a part that is not loaded, the API knows of more unread messages than we do
    return read === -1 && this.older ? Math.max(loaded, this._unreadInAll) : loaded;
  }

  /** Business messages that were read here, as far as the API does not know. */
  get readUntold(): number {
    const told = this.indexOf(this.receipts.visitor.read);
    return this.messages.slice(told + 1, this._readIndex + 1).filter(({ sender }) => sender === "business").length;
  }

  set unreadInAll(count: number) {
    this._unreadInAll = count;
  }

  private get _readIndex(): number {
    return Math.max(this.indexOf(this.viewed), this.indexOf(this.receipts.visitor.read));
  }

  private _catchUp(): Change[] {
    const applied: Change[] = [];
    if (!this.loaded) return applied;
    for (let next; (next = this._early.get(this.sequence + 1));) {
      this._apply(next);
      applied.push(next);
    }
    this._dropEarly();
    return applied;
  }

  private _dropEarly(): void {
    for (const sequence of this._early.keys()) if (sequence <= this.sequence) this._early.delete(sequence);
  }

  private _apply(change: Change): void {
    this.sequence = change.sequence;
    this.heardOf(change.sequence);
    if (this._applied.has(change.eventId)) return;
    this._applied.add(change.eventId);
    if (this._applied.size > REMEMBERED) this._applied.delete(this._applied.values().next().value!);

    const { what } = change;
    switch (what.kind) {
      case "created":
        if (this.indexOf(what.message.id) !== -1) {
          this._change(what.message.id, (message) => ({ ...message, senderName: what.message.senderName }));
          if (this._prefix) this.messages = [...this._prefix.values(), ...this.messages];
          this._prefix = null;
        } else if (this._prefix) this._prefix.set(what.message.id, what.message);
        else this.messages = [...this.messages, what.message];
        if (what.message.sender === "business") this._unreadInAll++;
        for (const id of what.closedPrompts) this._closePrompt(id, what.message);
        break;
      case "reaction":
        this._change(what.messageId, (message) => {
          const reactions = { ...message.reactions };
          if (what.emoji) reactions[what.sender] = what.emoji;
          else delete reactions[what.sender];
          return { ...message, reactions };
        });
        break;
      case "delivered":
      case "read":
        this.advance(what.side, what.kind, what.through);
        break;
    }
  }

  private _closePrompt(id: string, by: Message): void {
    this._change(id, (message) => {
      if (message.content.type !== "prompt") return message;
      const choice = by.replyTo === id && by.content.type === "reply" ? by.content.optionId : null;
      return {
        ...message,
        content: { ...message.content, state: choice ? "answered" : "closed", selectedOptionId: choice },
      };
    });
  }

  /** Messages are never changed in place, so that a listener can compare by identity. */
  private _change(id: string, change: (message: Message) => Message): void {
    const apply = (message: Message) => (message.id === id ? change(message) : message);
    this._pendingChanges?.push(apply);
    const waiting = this._prefix?.get(id);
    if (waiting) this._prefix!.set(id, change(waiting));
    this.messages = this.messages.map(apply);
  }
}
