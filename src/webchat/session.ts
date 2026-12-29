import type { Socket } from "socket.io-client";
import { io } from "socket.io-client";

import type { WebchatApi } from "./api";
import { isWebchatError } from "./api";
import type {
  Acknowledgement,
  Availability,
  Conversation,
  DurableEvent,
  EventPage,
  MessagePage,
  Outgoing,
  PublicMessage,
  RecoverySnapshot,
  Settings,
  Unread,
} from "./contract";
import type { ActiveIdentity, PendingText } from "./identity";
import { IdentityStore, pageContext, scopeKey } from "./identity";
import { EventBuffer } from "./recovery";

export interface SessionView {
  messages: PublicMessage[];
  pending: PendingText[];
  failed: Set<string>;
  started: boolean;
  availability?: Availability;
  status: string;
  unread: number;
  lastUnreadMessageId?: string | null;
  retryAfter?: number;
  typing: boolean;
  snapshot?: RecoverySnapshot;
  hasOlder: boolean;
  storageWarning: boolean;
  draft?: string;
  reconnecting: boolean;
  updateRequired?: boolean;
  interactionsSyncing?: boolean;
}
interface SessionOptions {
  win: Window;
  api: WebchatApi;
  settings: Settings;
  notify: (view: SessionView) => void;
  hideWidget: () => void;
  verify: (siteKey: string) => Promise<string>;
  socketFactory?: typeof io;
  wait?: (ms: number) => Promise<void>;
}
const text = (error: unknown): string => {
  if (!isWebchatError(error)) return "Could not connect. Try again.";
  switch (error.code) {
    case "MESSAGE_RATE_LIMITED":
      return "Please wait " + String(error.payload.retry_after ?? "a moment") + " seconds before retrying.";
    case "CHAT_UNAVAILABLE":
      return "Chat is temporarily unavailable.";
    case "VERIFICATION_FAILED":
      return "Verification failed. Please retry.";
    case "STALE_INTERACTION":
      return "This option is no longer available. Please use the latest options.";
    case "MESSAGE_ID_CONFLICT":
      return "This message could not be sent. Compose a new message to try again.";
    case "WIDGET_UPDATE_REQUIRED":
      return "Please refresh this page to use the latest chat widget.";
    default:
      return "Message could not be sent. Please try again.";
  }
};
const expiry = (e: unknown) =>
  isWebchatError(e) && ["INVALID_CREDENTIAL", "CONVERSATION_EXPIRED", "CONVERSATION_REVOKED"].includes(e.code);
const hidden = (e: unknown) => isWebchatError(e) && ["ORIGIN_NOT_ALLOWED", "CHANNEL_DISABLED"].includes(e.code);
const transient = (e: unknown) => isWebchatError(e) && e.status >= 500 && e.code === "SERVICE_UNAVAILABLE";

export class WebchatSession {
  readonly store: IdentityStore;
  readonly view: SessionView = {
    messages: [],
    pending: [],
    failed: new Set(),
    started: false,
    status: "",
    unread: 0,
    typing: false,
    hasOlder: false,
    storageWarning: false,
    reconnecting: false,
  };
  private readonly buffer: EventBuffer;
  private secret: string | null = null;
  private socket?: Socket;
  private socketReady = false;
  private opening = false;
  private open = false;
  private stopped = false;
  private syncing: string | null = null;
  private before: string | null = null;
  private serverOrder: string[] = [];
  private polling: number | undefined;
  private heartbeat: number | undefined;
  private typingRefresh: number | undefined;
  private typingStop: number | undefined;
  private reconnectTimer: number | undefined;
  private reconnectDelay = 1000;
  private reconnectAfter = 0;
  private interactionRefresh = 0;
  private interactionSync?: { owner: string; promise: Promise<void> };
  private interactionSequence = -1;
  private sending = new Set<string>();
  private pendingReceipts = new Map<string, string>();
  private sentReceipts = new Map<string, string>();
  private pollDelay = 5000;
  private typingTimer: number | undefined;
  private rateTimer: number | undefined;
  private lastAvailabilityCheck = 0;
  private readonly wait: (ms: number) => Promise<void>;
  private stopUpdateListener: () => void;
  constructor(private readonly options: SessionOptions) {
    this.store = new IdentityStore(options.win, scopeKey(options.settings.identity_scope, options.api.key));
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => options.win.setTimeout(resolve, ms)));
    this.buffer = new EventBuffer((event) => this.applyEvent(event));
    this.stopUpdateListener = this.api.onUpdateRequired(() => queueMicrotask(() => this.requireUpdate()));
    options.win.addEventListener("storage", this.onStorage);
    options.win.addEventListener("online", this.onOnline);
    options.win.document.addEventListener("visibilitychange", this.onVisibility);
  }
  private get win() {
    return this.options.win;
  }
  private get api() {
    return this.options.api;
  }
  private active() {
    return this.store.read().active;
  }
  get authorizedSecret(): string | null {
    const a = this.active();
    return a?.accepted ? a.secret : null;
  }
  private isCurrent(secret: string) {
    return !this.stopped && this.active()?.secret === secret;
  }
  private update() {
    const current = this.active();
    this.view.pending = current?.pending ?? [];
    this.view.failed = new Set(this.view.pending.filter((p) => p.failed).map((p) => p.id));
    this.view.started = current?.accepted ?? false;
    this.view.storageWarning = !this.store.persistent;
    this.options.notify(this.view);
  }
  private requireUpdate(error?: unknown): boolean {
    if (this.stopped) return false;
    if (error !== undefined && !(isWebchatError(error) && error.code === "WIDGET_UPDATE_REQUIRED")) return false;
    this.view.updateRequired = true;
    this.stopTyping();
    this.disconnect();
    this.stopPoll();
    this.view.status = "Please refresh this page to use the latest chat widget.";
    this.update();
    return true;
  }
  private setStatus(value: string) {
    if (this.view.updateRequired) return;
    this.view.status = value;
    this.update();
  }
  private clearConversation() {
    this.disconnect();
    this.secret = null;
    this.view.messages = [];
    this.view.snapshot = undefined;
    this.view.interactionsSyncing = false;
    this.interactionRefresh++;
    this.interactionSequence = -1;
    this.view.availability = undefined;
    this.view.typing = false;
    this.view.unread = 0;
    this.view.lastUnreadMessageId = undefined;
    this.view.retryAfter = undefined;
    if (this.rateTimer !== undefined) this.win.clearInterval(this.rateTimer);
    this.rateTimer = undefined;
    this.view.failed.clear();
    this.before = null;
    this.serverOrder = [];
    this.view.hasOlder = false;
    this.buffer.clear();
    this.pendingReceipts.clear();
    this.sentReceipts.clear();
    this.update();
  }
  private adopt(active?: ActiveIdentity) {
    if (this.secret !== (active?.secret ?? null)) {
      this.clearConversation();
      this.secret = active?.secret ?? null;
    }
  }
  show() {
    if (this.stopped) return;
    this.open = true;
    void this.initialize();
  }
  hide() {
    this.open = false;
    this.stopTyping();
    this.disconnect();
    this.view.reconnecting = false;
    this.armPoll();
    this.update();
  }
  destroy() {
    this.stopped = true;
    this.stopUpdateListener();
    this.stopTyping();
    this.disconnect();
    this.stopPoll();
    if (this.rateTimer !== undefined) this.win.clearInterval(this.rateTimer);
    this.win.removeEventListener("storage", this.onStorage);
    this.win.removeEventListener("online", this.onOnline);
    this.win.document.removeEventListener("visibilitychange", this.onVisibility);
  }
  private onStorage = (event: StorageEvent) => {
    if (event.key !== this.store.key || this.stopped) return;
    const active = this.active();
    if (active?.secret !== this.secret) {
      this.adopt(active);
      if (this.open) void this.initialize();
    } else this.update();
  };
  private onOnline = () => {
    void this.initialize();
  };
  private onVisibility = () => {
    if (this.win.document.hidden) {
      this.stopTyping();
      this.disconnect();
      this.stopPoll();
    } else if (this.open) void this.initialize();
    else {
      void this.poll();
      this.armPoll();
    }
  };
  private async initialize() {
    if (this.opening || this.stopped || this.view.updateRequired || this.api.updateRequired) return;
    this.opening = true;
    const active = this.active();
    const identity = active?.secret;
    try {
      void this.flushRevocations();
      this.adopt(active);
      if (!this.open) {
        this.armPoll();
        await this.poll();
        return;
      }
      if (active?.accepted) {
        const result = await this.api.json<Conversation>("/conversation", "GET", active.secret);
        if (!this.isCurrent(active.secret)) return;
        if (this.buffer.cursor) {
          await this.recover(active.secret);
          await this.refreshInteractions(active.secret);
        } else await this.history(active.secret);
        if (!this.isCurrent(active.secret)) return;
        this.view.unread = result.unread_count;
        this.view.lastUnreadMessageId = result.last_message_id;
        this.connect(active.secret);
      }
      await this.checkAvailability();
      if (this.active()?.secret !== identity) return;
      if (active?.pending.length) void this.retryAll(false);
    } catch (error) {
      if (this.active()?.secret !== identity || this.stopped || this.requireUpdate(error)) return;
      if (active && expiry(error) && active.accepted) await this.expired(active.secret);
      else if (hidden(error)) {
        this.disconnect();
        this.options.hideWidget();
      } else this.setStatus(text(error));
    } finally {
      this.opening = false;
      if (this.open && this.active()?.secret !== identity && !this.stopped) void this.initialize();
      this.armPoll();
      this.update();
    }
  }
  private async checkAvailability() {
    const secret = this.authorizedSecret ?? undefined;
    const result = await this.api.json<Availability>("/availability", "GET", secret);
    if (this.stopped || this.authorizedSecret !== (secret ?? null)) return;
    this.lastAvailabilityCheck = Date.now();
    this.view.availability = result;
    this.update();
  }
  async refreshAvailability() {
    if (this.view.updateRequired || this.api.updateRequired) return;
    try {
      await this.checkAvailability();
    } catch (error) {
      if (this.requireUpdate(error)) return;
      if (hidden(error)) this.options.hideWidget();
      else this.setStatus(text(error));
    }
  }
  async send(value: string) {
    if (!value.trim() || value.length > 4096 || this.stopped || this.view.updateRequired) return;
    this.stopTyping();
    const { secret, pending } = await this.store.queue(value, pageContext(this.win));
    this.view.draft = undefined;
    this.adopt(this.active());
    this.view.failed.delete(pending.id);
    this.setStatus("");
    await this.sendPending(secret, pending);
  }
  async retry(id: string) {
    const active = this.active(),
      pending = active?.pending.find((x) => x.id === id);
    if (!active || !pending || pending.terminal || this.view.updateRequired || (this.view.retryAfter ?? 0) > 0) return;
    await this.store.markFailed(active.secret, id, false);
    this.update();
    await this.sendPending(active.secret, pending);
  }
  private async retryAll(includeFailed: boolean) {
    const active = this.active();
    if (!active) return;
    for (const pending of active.pending)
      if (!this.view.updateRequired && !pending.terminal && (includeFailed || !pending.failed))
        await this.sendPending(active.secret, pending);
  }
  private async sendPending(secret: string, pending: PendingText) {
    if (this.sending.has(pending.id) || !this.isCurrent(secret) || pending.terminal || this.view.updateRequired) return;
    this.sending.add(pending.id);
    const body: Outgoing = {
      type: "text",
      client_message_id: pending.id,
      text: { body: pending.text },
      context: pending.context,
    };
    const path = pending.start ? "/conversations" : "/messages";
    let verified = false;
    let retryDelay = 0;
    try {
      for (const [attempt, delay] of [0, 1000, 2000, 4000, 8000, 16000].entries()) {
        if (delay) await this.wait(Math.max(delay * (0.8 + Math.random() * 0.4), retryDelay));
        if (!this.isCurrent(secret) || this.view.updateRequired || this.api.updateRequired) return;
        if (!this.win.navigator.onLine) {
          this.setStatus("Offline. Your message will retry when you reconnect.");
          return;
        }
        try {
          let ack: Acknowledgement;
          try {
            ack = await this.api.json<Acknowledgement>(path, "POST", secret, body);
          } catch (error) {
            if (
              isWebchatError(error) &&
              error.code === "VERIFICATION_REQUIRED" &&
              !verified &&
              typeof error.payload.site_key === "string"
            ) {
              verified = true;
              const token = await this.options.verify(error.payload.site_key);
              if (!this.isCurrent(secret) || this.view.updateRequired || this.api.updateRequired) return;
              ack = await this.api.json<Acknowledgement>(path, "POST", secret, { ...body, verification_token: token });
            } else throw error;
          }
          if (!this.isCurrent(secret)) return;
          if (ack.client_message_id !== pending.id) throw new Error("Acknowledgement mismatch");
          await this.store.acknowledge(secret, pending.id);
          if (!this.isCurrent(secret)) return;
          this.mergeMessages(
            [
              {
                id: ack.message_id,
                sender: "visitor",
                created_at: ack.accepted_at,
                type: "text",
                text: { body: pending.text },
              },
            ],
            false,
            false,
          );
          this.view.failed.delete(pending.id);
          this.setStatus("");
          if (this.open && !this.socket) {
            if (this.buffer.cursor) await this.recover(secret);
            else await this.history(secret).catch(() => {});
            if (this.isCurrent(secret)) this.connect(secret);
          }
          void this.refreshAvailability();
          return;
        } catch (error) {
          if (!this.isCurrent(secret)) return;
          if (expiry(error)) {
            await this.expired(secret, pending.text);
            return;
          }
          if (hidden(error)) {
            this.options.hideWidget();
            return;
          }
          if (transient(error) && attempt < 5) {
            retryDelay =
              isWebchatError(error) && typeof error.payload.retry_after === "number"
                ? error.payload.retry_after * 1000
                : 0;
            continue;
          }
          const terminal =
            isWebchatError(error) && ["MESSAGE_ID_CONFLICT", "WIDGET_UPDATE_REQUIRED"].includes(error.code);
          this.requireUpdate(error);
          await this.store.markFailed(secret, pending.id, true, terminal);
          if (!this.isCurrent(secret)) return;
          if (
            isWebchatError(error) &&
            error.code === "MESSAGE_RATE_LIMITED" &&
            typeof error.payload.retry_after === "number"
          ) {
            this.rateLimit(error.payload.retry_after);
            return;
          }
          this.setStatus(
            isWebchatError(error) && error.code === "CHAT_UNAVAILABLE"
              ? this.options.settings.unavailable_message
              : text(error),
          );
          return;
        }
      }
    } finally {
      this.sending.delete(pending.id);
      this.update();
    }
  }
  private rateLimit(seconds: number) {
    if (this.rateTimer !== undefined) this.win.clearInterval(this.rateTimer);
    const deadline = Date.now() + Math.max(0, seconds) * 1000;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      this.view.retryAfter = remaining;
      this.setStatus(
        remaining > 0 ? "Please wait " + remaining + " seconds before retrying." : "You can retry your message now.",
      );
      if (remaining === 0 && this.rateTimer !== undefined) {
        this.win.clearInterval(this.rateTimer);
        this.rateTimer = undefined;
      }
    };
    this.rateTimer = this.win.setInterval(update, 1000);
    update();
  }
  private async expired(secret: string, draft?: string) {
    if (!this.isCurrent(secret)) return;
    await this.store.forget(secret);
    if (this.active() || this.secret !== secret || this.stopped) return;
    this.clearConversation();
    this.view.draft = draft;
    this.view.status = "This chat has expired. Your draft is kept. Sending will start a new chat.";
    this.update();
  }
  async reset() {
    if (this.view.updateRequired) return;
    this.stopTyping();
    await this.store.reset();
    this.clearConversation();
    this.view.draft = undefined;
    this.view.status = "";
    this.update();
    await this.flushRevocations();
    void this.refreshAvailability();
  }
  private async flushRevocations() {
    if (this.view.updateRequired) return;
    for (const secret of this.store.read().revoking) {
      try {
        await this.api.json("/conversation", "DELETE", secret);
        await this.store.doneRevoking(secret);
      } catch (error) {
        if (this.requireUpdate(error)) return;
        if (expiry(error)) await this.store.doneRevoking(secret);
        else
          this.setStatus("New chat started locally. The previous reset is incomplete; it will retry when connected.");
      }
    }
  }
  private mergeMessages(messages: PublicMessage[], older = false, authoritative = true) {
    const ordered = older ? [...messages, ...this.view.messages] : [...this.view.messages, ...messages];
    const byId = new Map<string, PublicMessage>();
    for (const message of ordered) if (typeof message.id === "string") byId.set(message.id, message);
    if (authoritative) {
      const incoming = messages.map((m) => m.id);
      const retained = this.serverOrder.filter((id) => !incoming.includes(id));
      this.serverOrder = older ? [...incoming, ...retained] : [...retained, ...incoming];
    }
    const incomingOrder = new Map(this.serverOrder.map((id, i) => [id, i]));
    this.view.messages = [...byId.values()].sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        (incomingOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (incomingOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  private applySnapshot(snapshot: RecoverySnapshot) {
    this.view.snapshot = snapshot;
    this.interactionSequence = snapshot.sequence;
    this.view.interactionsSyncing = false;
    this.view.unread = snapshot.unread_count;
    this.buffer.reset(snapshot);
  }
  private async history(secret: string) {
    const page = await this.api.json<MessagePage>("/messages", "GET", secret);
    if (!this.isCurrent(secret)) return;
    this.mergeMessages(page.messages);
    this.before = page.pagination.before;
    this.view.hasOlder = page.pagination.has_older;
    this.applySnapshot(page.snapshot);
    this.update();
  }
  /** Read the authoritative prompt aliases without resetting the durable event cursor.
   * A snapshot can include an obsolete state without any new durable event. Gate old buttons
   * during reconciliation, and do not let an older response overwrite the latest state. */
  private refreshInteractions(secret: string): Promise<void> {
    if (!this.isCurrent(secret) || !this.open || this.view.updateRequired) return Promise.resolve();
    this.interactionRefresh++;
    this.view.interactionsSyncing = true;
    this.update();
    if (this.interactionSync?.owner === secret) return this.interactionSync.promise;
    const promise = this.fetchInteractionState(secret);
    this.interactionSync = { owner: secret, promise };
    void promise.finally(() => {
      if (this.interactionSync?.promise === promise) this.interactionSync = undefined;
      if (this.isCurrent(secret)) this.update();
    });
    return promise;
  }
  private async fetchInteractionState(secret: string) {
    while (this.isCurrent(secret) && this.open && !this.view.updateRequired) {
      const request = this.interactionRefresh;
      try {
        const result = await this.api.json<Conversation>("/conversation", "GET", secret);
        if (!this.isCurrent(secret) || !this.open) return;
        if (request !== this.interactionRefresh) continue;
        this.reconcileInteractions(result.snapshot, request);
      } catch (error) {
        if (!this.isCurrent(secret) || this.requireUpdate(error)) return;
        if (expiry(error)) await this.expired(secret);
        else if (hidden(error)) this.options.hideWidget();
        // A temporary failure leaves stale controls unavailable; polling retries the snapshot.
      }
      return;
    }
  }
  private reconcileInteractions(snapshot: RecoverySnapshot | undefined, request: number) {
    if (request !== this.interactionRefresh) return;
    if (!snapshot || !this.view.snapshot) return;
    if (snapshot.sequence < Math.max(this.buffer.sequence, this.interactionSequence)) return;
    this.view.snapshot.interactions = snapshot.interactions;
    this.interactionSequence = snapshot.sequence;
    this.view.interactionsSyncing = false;
  }
  private actionAllowed(body: Outgoing) {
    const caps = this.view.availability;
    if (body.type === "reaction") return caps?.can_react === true;
    if (body.type === "interactive") {
      if (this.view.interactionsSyncing) return false;
      const type = (body.interactive as { type?: string } | undefined)?.type;
      return type === "csat_reply" ? caps?.can_submit_csat === true : caps?.can_send === true;
    }
    if (body.type === "location") return caps?.can_send === true;
    return caps?.can_upload === true && caps.can_send === true;
  }
  /** Non-text actions and approved uploads use the same admission boundary and exact frozen body on retry. */
  async sendAction(body: Outgoing, owner: string): Promise<Acknowledgement> {
    if (!this.isCurrent(owner) || !this.authorizedSecret || this.view.updateRequired)
      throw new Error("Conversation changed");
    if (!this.actionAllowed(body)) throw new Error("This action is currently unavailable.");
    for (const [attempt, delay] of [0, 1000, 2000, 4000, 8000, 16000].entries()) {
      if (delay) await this.wait(delay * (0.8 + Math.random() * 0.4));
      if (!this.isCurrent(owner) || this.view.updateRequired) throw new Error("Conversation changed");
      try {
        const ack = await this.api.json<Acknowledgement>("/messages", "POST", owner, body);
        if (!this.isCurrent(owner) || ack.client_message_id !== body.client_message_id)
          throw new Error("Conversation changed");
        await this.recover(owner);
        if (!this.isCurrent(owner)) throw new Error("Conversation changed");
        void this.refreshAvailability();
        return ack;
      } catch (error) {
        if (!this.isCurrent(owner)) throw error;
        if (isWebchatError(error) && error.code === "WIDGET_UPDATE_REQUIRED") {
          this.requireUpdate(error);
        }
        if (expiry(error)) await this.expired(owner);
        else if (hidden(error)) this.options.hideWidget();
        else if (isWebchatError(error) && error.code === "STALE_INTERACTION") {
          await this.recover(owner);
          await this.refreshInteractions(owner);
        } else if (transient(error) && attempt < 5) continue;
        throw error;
      }
    }
    throw new Error("Could not send action");
  }
  async older() {
    const secret = this.authorizedSecret,
      before = this.before;
    if (!secret || !before || this.view.updateRequired) return;
    try {
      const page = await this.api.json<MessagePage>("/messages?before=" + encodeURIComponent(before), "GET", secret);
      if (!this.isCurrent(secret)) return;
      this.mergeMessages(page.messages, true);
      this.before = page.pagination.before;
      this.view.hasOlder = page.pagination.has_older;
      this.update();
    } catch (error) {
      if (!this.requireUpdate(error)) this.setStatus(text(error));
    }
  }
  private applyEvent(event: DurableEvent) {
    const snapshot = this.view.snapshot;
    if (event.event === "message.created") {
      const message = event.data as PublicMessage;
      this.mergeMessages([message]);
      if (message.sender === "business" && this.open) this.receipt("message.delivered", message.id);
      if (message.interaction && snapshot && event.sequence > this.interactionSequence) {
        const old = snapshot.interactions.find(
          (x) => x.interaction.interaction_id === message.interaction?.interaction_id,
        );
        if (old) {
          for (const alias of snapshot.interactions)
            if (alias.interaction.interaction_id === message.interaction.interaction_id)
              alias.interaction = message.interaction;
        } else
          snapshot.interactions.push({ message_id: message.reply_to ?? message.id, interaction: message.interaction });
      }
      if (message.interaction && this.authorizedSecret) void this.refreshInteractions(this.authorizedSecret);
    } else if (event.event === "message.reaction" && snapshot) {
      const data = event.data as { message_id: string; sender: "visitor" | "business"; emoji: string };
      const reaction = snapshot.reactions.find((r) => r.message_id === data.message_id);
      if (reaction) reaction[data.sender] = data.emoji || null;
      else
        snapshot.reactions.push({
          message_id: data.message_id,
          visitor: data.sender === "visitor" ? data.emoji : null,
          business: data.sender === "business" ? data.emoji : null,
        });
    } else if ((event.event === "message.delivered" || event.event === "message.read") && snapshot) {
      const data = event.data as {
        side: "visitor" | "business";
        through_message_id: string;
        delivered_at?: string;
        read_at?: string;
      };
      const kind = event.event === "message.read" ? "read" : "delivered";
      snapshot.receipts[data.side][kind] = {
        through_message_id: data.through_message_id,
        at: data.read_at ?? data.delivered_at ?? null,
      };
    }
    this.update();
  }
  private connect(secret: string) {
    if (
      !this.open ||
      this.stopped ||
      this.view.updateRequired ||
      this.api.updateRequired ||
      this.win.document.hidden ||
      this.socket ||
      !this.isCurrent(secret)
    )
      return;
    const socket = (this.options.socketFactory ?? io)(new URL(this.api.base).origin + "/webchat", {
      auth: { widget_key: this.api.key, visitor_secret: secret },
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      randomizationFactor: 0.5,
      timeout: 10000,
    });
    this.socket = socket;
    const valid = () => this.socket === socket && this.isCurrent(secret);
    socket.on("conversation.ready", () => {
      if (!valid()) return;
      this.socketReady = true;
      this.reconnectDelay = 1000;
      this.reconnectAfter = 0;
      this.sentReceipts.clear();
      this.view.reconnecting = false;
      void this.recover(secret);
      void this.refreshInteractions(secret);
      this.flushReceipts();
      this.startHeartbeat();
      this.update();
    });
    for (const event of ["message.created", "message.reaction", "message.delivered", "message.read"]) {
      socket.on(event, (payload: Omit<DurableEvent, "event">) => {
        if (!valid()) return;
        this.buffer.add({ event, ...payload });
        if (this.buffer.hasGap) void this.recover(secret);
      });
    }
    socket.on("unread.updated", ({ data }: { data: Unread }) => {
      if (valid()) {
        this.view.unread = data.unread_count;
        this.view.lastUnreadMessageId = data.last_message_id;
        this.update();
      }
    });
    socket.on("availability.changed", ({ data }: { data: Availability }) => {
      if (valid()) {
        this.view.availability = data;
        this.update();
      }
    });
    socket.on("typing.changed", ({ data }: { data: { typing: boolean } }) => {
      if (valid()) {
        this.view.typing = data.typing;
        if (this.typingTimer) this.win.clearTimeout(this.typingTimer);
        if (data.typing)
          this.typingTimer = this.win.setTimeout(() => {
            this.view.typing = false;
            this.update();
          }, 8000);
        this.update();
      }
    });
    socket.on("conversation.revoked", () => {
      if (valid()) void this.expired(secret);
    });
    const disconnected = () => {
      if (!valid()) return;
      this.socketReady = false;
      this.sentReceipts.clear();
      this.reconnectAfter = Date.now() + this.reconnectDelay;
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
      this.stopHeartbeat();
      this.armPoll();
      if (this.reconnectTimer) this.win.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = this.win.setTimeout(() => {
        if (valid() && !this.socketReady) {
          this.view.reconnecting = true;
          this.update();
        }
      }, 3000);
    };
    socket.on("disconnect", disconnected);
    socket.on("connect_error", (error: Error & { data?: { code?: string } }) => {
      const code = error.data?.code;
      if (valid() && code === "WIDGET_UPDATE_REQUIRED") {
        this.api.requireUpdate();
        this.requireUpdate();
        return;
      }
      if (valid() && ["INVALID_CREDENTIAL", "CONVERSATION_EXPIRED", "CONVERSATION_REVOKED"].includes(code ?? ""))
        void this.expired(secret);
      else if (valid() && ["CHANNEL_DISABLED", "ORIGIN_NOT_ALLOWED"].includes(code ?? "")) this.options.hideWidget();
      else disconnected();
    });
    socket.connect();
    this.armPoll();
  }
  private disconnect() {
    const socket = this.socket;
    this.socket = undefined;
    this.socketReady = false;
    this.reconnectAfter = 0;
    this.reconnectDelay = 1000;
    this.sentReceipts.clear();
    socket?.removeAllListeners();
    socket?.disconnect();
    this.stopHeartbeat();
    if (this.reconnectTimer) this.win.clearTimeout(this.reconnectTimer);
  }
  private async recover(secret: string) {
    if (this.syncing === secret || this.view.updateRequired || !this.isCurrent(secret)) return;
    this.syncing = secret;
    try {
      if (!this.buffer.cursor) {
        await this.history(secret);
        return;
      }
      let more = true;
      while (more && this.isCurrent(secret) && !this.view.updateRequired && this.buffer.cursor) {
        const after: string = this.buffer.cursor;
        const page = await this.api.json<EventPage>("/events?after=" + encodeURIComponent(after), "GET", secret);
        if (!this.isCurrent(secret)) return;
        for (const e of page.events) this.buffer.add(e);
        more = page.pagination.has_more;
        if (more && this.buffer.cursor === after) break;
      }
      if (this.view.status === "Could not connect. Try again.") this.view.status = "";
    } catch (error) {
      if (!this.isCurrent(secret) || this.requireUpdate(error)) return;
      if (isWebchatError(error) && error.code === "CURSOR_EXPIRED") await this.history(secret).catch(() => {});
      else if (expiry(error)) await this.expired(secret);
      else if (hidden(error)) this.options.hideWidget();
      else this.view.reconnecting = true;
    } finally {
      if (this.syncing === secret) this.syncing = null;
      this.update();
    }
  }
  private stopPoll() {
    if (this.polling !== undefined) this.win.clearTimeout(this.polling);
    this.polling = undefined;
  }
  private armPoll() {
    this.stopPoll();
    if (this.stopped || this.view.updateRequired || this.api.updateRequired || this.win.document.hidden) return;
    this.polling = this.win.setTimeout(
      () => {
        void this.poll().finally(() => this.armPoll());
      },
      this.open ? this.pollDelay : 30000,
    );
  }
  private async poll() {
    if (this.stopped || this.view.updateRequired || this.api.updateRequired || this.win.document.hidden) return;
    const secret = this.authorizedSecret;
    try {
      if (!secret) {
        if (this.open && !this.view.availability?.can_start && Date.now() - this.lastAvailabilityCheck >= 60000)
          await this.checkAvailability();
        return;
      }
      if (!this.open || !this.socketReady) {
        const interactionRequest = this.interactionRefresh;
        const unread = this.open
          ? await this.api.json<Conversation>("/conversation", "GET", secret)
          : await this.api.json<Unread>("/unread", "GET", secret);
        if (!this.isCurrent(secret)) return;
        this.view.unread = unread.unread_count;
        this.view.lastUnreadMessageId = unread.last_message_id;
        if (this.open) {
          await this.recover(secret);
          if (!this.isCurrent(secret) || this.view.updateRequired) return;
          // Middleware rejection and server namespace disconnect are not auto-retried by Socket.IO.
          // Successful scoped HTTP authorization is the guard; Socket.IO owns active transport reconnects.
          if (this.socket && !this.socket.active && !this.socket.connected && Date.now() >= this.reconnectAfter)
            this.socket.connect();
          else if (!this.socket) this.connect(secret);
          if ("snapshot" in unread) this.reconcileInteractions((unread as Conversation).snapshot, interactionRequest);
          if (this.view.interactionsSyncing && !this.socketReady) await this.refreshInteractions(secret);
        }
      }
      if (this.open && this.socketReady && this.view.interactionsSyncing && !this.interactionSync)
        await this.refreshInteractions(secret);
      if (
        this.open &&
        (!this.socketReady || !this.view.availability?.can_send) &&
        Date.now() - this.lastAvailabilityCheck >= 60000
      )
        await this.checkAvailability();
      this.pollDelay = 5000;
    } catch (error) {
      if (this.authorizedSecret !== secret || this.stopped || this.requireUpdate(error)) return;
      this.pollDelay = Math.min(this.pollDelay * 2, 30000);
      if (secret && expiry(error)) await this.expired(secret);
      else if (hidden(error)) this.options.hideWidget();
    }
    this.update();
  }
  private startHeartbeat() {
    this.stopHeartbeat();
    const beat = () => {
      if (this.open && !this.win.document.hidden && this.socketReady)
        this.socket?.emit("presence.heartbeat", { data: { chat_open: true, visible: true } });
    };
    beat();
    this.heartbeat = this.win.setInterval(beat, 30000);
  }
  private stopHeartbeat() {
    if (this.heartbeat !== undefined) this.win.clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }
  receipt(event: "message.delivered" | "message.read", id: string) {
    if (event === "message.read" && (!this.open || this.win.document.hidden)) return;
    const last = this.pendingReceipts.get(event);
    if (last && this.view.messages.findIndex((m) => m.id === last) >= this.view.messages.findIndex((m) => m.id === id))
      return;
    this.pendingReceipts.set(event, id);
    this.flushReceipts();
  }
  private flushReceipts() {
    if (!this.socketReady) return;
    for (const [event, id] of this.pendingReceipts) {
      if (this.sentReceipts.get(event) !== id) {
        this.socket?.emit(event, { data: { through_message_id: id } });
        this.sentReceipts.set(event, id);
      }
    }
  }
  typing(value: string) {
    if (!value.trim() || !this.socketReady) {
      this.stopTyping();
      return;
    }
    const emit = () => {
      if (this.socketReady && this.open && !this.win.document.hidden)
        this.socket?.emit("typing.changed", { data: { typing: true } });
    };
    if (this.typingRefresh === undefined) {
      emit();
      this.typingRefresh = this.win.setInterval(emit, 3000);
    }
    if (this.typingStop !== undefined) this.win.clearTimeout(this.typingStop);
    this.typingStop = this.win.setTimeout(() => this.stopTyping(), 5000);
  }
  private stopTyping() {
    if (this.typingRefresh !== undefined) {
      this.win.clearInterval(this.typingRefresh);
      this.socket?.emit("typing.changed", { data: { typing: false } });
    }
    if (this.typingStop !== undefined) this.win.clearTimeout(this.typingStop);
    this.typingRefresh = undefined;
    this.typingStop = undefined;
  }
}
