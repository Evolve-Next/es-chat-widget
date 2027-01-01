import { h } from "../../core/dom";
import type { ChatItem } from "../conversation";
import { APP_TEXT } from "../strings";
import type { ReactionControl, Reactions } from "./reactions";
import type { Shown } from "./shown";
import { button, momentText } from "./ui";

export interface MessageList {
  /** The list itself. */
  element: HTMLElement;
  /** Makes the list show these. Without `canAct` a failed message only says so: nothing can be sent any more. Elements of messages that stay are kept, and so are focus and selection in them. */
  update(items: ChatItem[], canAct: boolean, pendingText?: string | null, holdPast?: boolean): void;
  /** The element of a message that is shown. */
  find(key: string): HTMLElement | undefined;
  /** What a screen reader says when this message arrives. */
  heard(key: string): string;
  /** Stops every video and sound. */
  pause(): void;
}

export interface MessageListOptions {
  render(item: ChatItem): Shown;
  reactions: Reactions;
  say(text: string): void;
  businessName: string;
  whatsapp: () => HTMLElement | null;
  retry(key: string): void;
  /** Puts the text of a failed message back into the message field. */
  edit(item: ChatItem): void;
  /** Takes a failed message away that is no text. */
  remove(key: string): void;
}

/**
 * Rows are kept in groups of about this many. The browser then skips the groups that did not change: with 2,000 messages
 * a new one costs it 5 ms and not 30.
 */
const GROUP_SIZE = 50;
/** Visitor headings over this many Unicode characters step down from 24/31 to 18/27. */
const LONG_HEADING = 90;

interface Row {
  element: HTMLElement;
  body: HTMLElement;
  author: HTMLElement;
  extra: HTMLElement;
  before?: ChatItem;
  delay?: ReturnType<typeof setTimeout>;
  meta: HTMLElement;
  shown: Shown | null;
  /** On messages of the business. */
  reaction: ReactionControl | null;
  marks: ReturnType<Reactions["marks"]>;
  /** What it shows. */
  item: ChatItem | null;
  canAct: boolean;
  pending: string | null;
  isPast: boolean;
}

/** The engine makes new items each time, but keeps the content of a message that did not change. */
const sameContent = ({ content }: ChatItem, other: ChatItem) =>
  content === other.content || comparable(content) === comparable(other.content);
/** A prompt that gets its answer stays the same prompt: `Shown.update` marks the answer. */
const comparable = (content: ChatItem["content"]) =>
  JSON.stringify(content.type === "prompt" ? { ...content, state: null, selectedOptionId: null } : content);
const sameMeta = (item: ChatItem, other: ChatItem) =>
  (["createdAt", "status", "failure", "canRetry"] as const).every((name) => item[name] === other[name]) &&
  item.reactions.business === other.reactions.business;

const textButton = (label: string, onClick: () => void) => button("text-button", label, onClick);

export const createMessageList = (options: MessageListOptions): MessageList => {
  const element = h("div", { className: "messages" });
  const rows = new Map<string, Row>();

  let today = "";
  let midnight: ReturnType<typeof setTimeout>;
  const create = (item: ChatItem, canAct: boolean): Row => {
    // Who wrote it: seen by its typography, and heard
    const author = h("bdi");
    const body = h("div", { className: "bubble", attrs: { lang: "" } });
    const meta = h("div", { className: "meta" });
    const reaction = item.sender === "business" ? options.reactions.control() : null;
    const extra = h("div", { className: "extra" }, reaction ? [reaction.button] : []);
    // The first letter of the message decides at which edge all of it stands, also its time, state and error
    const row = h("div", { className: `message ${item.sender}`, attrs: { dir: "auto" } }, [author, body, extra, meta]);
    const marks = { mine: null, problem: null };
    let hover: ReturnType<typeof setTimeout>;
    row.onpointerenter = (event) => {
      if (event.pointerType === "mouse") hover = setTimeout(() => row.classList.add("pointed"), 350);
    };
    row.onclick = row.onpointerleave = () => {
      clearTimeout(hover);
      row.classList.remove("pointed");
    };
    return {
      element: row,
      body,
      author,
      extra,
      meta,
      shown: null,
      reaction,
      marks,
      item: null,
      canAct,
      pending: null,
      isPast: false,
    };
  };

  const rowAfter = (row: Element | null) =>
    row
      ? (row.nextElementSibling ?? row.parentElement!.nextElementSibling?.firstElementChild)
      : element.firstElementChild?.firstElementChild;

  const newGroup = (after: Element | null) => {
    const group = h("div", { className: "group" });
    element.insertBefore(group, after ? after.nextElementSibling : element.firstElementChild);
    return group;
  };

  const take = (row: Element) => {
    const group = row.parentElement;
    row.remove();
    if (group && !group.childElementCount) group.remove();
  };

  /** Puts `row` behind `previous`, or at the start. */
  const place = (row: Element, previous: Element | null) => {
    if (row.parentElement) take(row);
    const isRoomIn = (group: Element | null | undefined) => group && group.childElementCount < GROUP_SIZE;
    if (previous) {
      const group = previous.parentElement!;
      // Into the middle of a group also when it is full
      if (previous.nextElementSibling || isRoomIn(group)) previous.after(row);
      else newGroup(group).append(row);
    } else {
      const first = element.firstElementChild;
      (isRoomIn(first) ? first! : newGroup(null)).prepend(row);
    }
  };

  const drawMeta = (
    item: ChatItem,
    { mine, problem }: Row["marks"],
    canAct: boolean,
    pending: string | null,
  ): Node[] => {
    const { status, failure, key } = item;
    const nodes: Node[] = [];
    for (const side of ["visitor", "business"] as const) {
      const emoji = side === "visitor" ? mine : item.reactions.business;
      const who = side === "visitor" ? APP_TEXT.you : options.businessName;
      if (emoji) {
        nodes.push(
          h("span", { className: "reaction" }, [
            h("span", { attrs: { "aria-hidden": "true" }, text: emoji }),
            h("span", { className: "sr-only", text: APP_TEXT.reaction(who, emoji) }),
          ]),
        );
      }
    }
    if (status !== "failed") {
      if (status) {
        const isPending = status === "sending";
        nodes.push(
          h("span", {
            className: isPending ? "status pending" : "status",
            text: isPending && pending ? pending : APP_TEXT.status[status],
          }),
        );
      }
      if (problem) nodes.push(h("span", { className: "failure", text: problem }));
      return nodes;
    }
    nodes.push(h("span", { className: "failure", text: APP_TEXT.failures[failure ?? ""] ?? APP_TEXT.status.failed }));
    if (!canAct) return nodes;
    if (item.canRetry) nodes.push(button("text-button retry", APP_TEXT.retry, () => options.retry(key)));
    if (item.content.type === "text") nodes.push(textButton(APP_TEXT.edit, () => options.edit(item)));
    else nodes.push(textButton(APP_TEXT.remove, () => options.remove(key)));
    const whatsapp = failure === "VERIFICATION_FAILED" ? options.whatsapp() : null;
    if (whatsapp) nodes.push(whatsapp);
    return nodes;
  };

  return {
    element,
    find: (key) => rows.get(key)?.element,
    heard(key) {
      const { shown, body } = rows.get(key) ?? {};
      return shown?.heard ?? body?.innerText ?? "";
    },
    pause() {
      clearTimeout(midnight);
      for (const { shown } of rows.values()) shown?.pause?.();
    },
    update(items, canAct, pending = null, holdPast = false) {
      clearTimeout(midnight);
      const now = new Date();
      const changedDay = today !== now.toDateString();
      today = now.toDateString();
      if (items.length)
        midnight = setTimeout(() => this.update(items, canAct, pending), now.setHours(24, 0, 0, 0) - Date.now() + 1);
      const shown = new Set(items.map(({ key }) => key));
      for (const [key, row] of rows) {
        if (shown.has(key)) continue;
        row.shown?.close?.();
        clearTimeout(row.delay);
        take(row.element);
        rows.delete(key);
      }
      // Everything strictly before the latest Visitor message gets the quiet past colour
      let turnIndex = items.length - 1;
      while (turnIndex >= 0 && items[turnIndex]!.sender !== "visitor") turnIndex--;
      // There can be thousands of rows: each does something only when it has to
      let previous: Element | null = null;
      for (const [index, item] of items.entries()) {
        let row = rows.get(item.key);
        if (!row) rows.set(item.key, (row = create(item, canAct)));
        const { item: shownItem, author, extra } = row;
        const before = items[index - 1];
        if (!shownItem || item.senderName !== shownItem.senderName || before?.senderName !== row.before?.senderName) {
          author.textContent = item.senderName || (item.sender === "visitor" ? APP_TEXT.you : options.businessName);
          author.className = item.senderName && item.senderName !== before?.senderName ? "person" : "sr-only";
        }
        if (changedDay || item.createdAt !== shownItem?.createdAt || before?.createdAt !== row.before?.createdAt) {
          row.element.querySelector(".break")?.remove();
          extra.querySelector("time")?.remove();
          const date = new Date(item.createdAt);
          if (Number.isFinite(+date)) {
            const text = momentText(+date);
            extra.prepend(h("time", { attrs: { datetime: item.createdAt }, text }));
            const prior = before && new Date(before.createdAt);
            if (date.toDateString() !== (prior?.toDateString() ?? today) || (prior && +date - +prior >= 3600000))
              row.element.prepend(h("bdi", { className: "break", attrs: { "aria-hidden": "true" }, text }));
          }
        }
        if (item.replyTo || shownItem?.replyTo) row.element.classList.toggle("reply", item.replyTo === before?.id);
        row.before = before;
        if (!row.shown || !shownItem || !sameContent(item, shownItem)) {
          row.shown?.close?.();
          row.shown = options.render(item);
          row.body.replaceChildren(...row.shown.nodes);

          if (item.sender === "visitor") {
            const { content } = item;
            const type = content.type === "outgoing" ? content.submission.type : content.type;
            const heading = ["text", "reply", "interactive"].includes(type);
            row.element.classList.toggle("heading", heading);
            const size = [
              ...(content.type === "text"
                ? content.text
                : ((heading ? row.body : row.body.querySelector(".caption"))?.textContent ?? "")),
            ].length;
            row.element.classList.toggle("long", size > LONG_HEADING);
          }
        } else {
          row.shown.update?.(item);
        }
        const isPast = holdPast ? row.isPast : turnIndex > 0 && index < turnIndex;
        if (row.isPast !== isPast) {
          row.isPast = isPast;
          row.element.classList.toggle("past", isPast);
        }
        const marks = options.reactions.marks(item);
        const hasNewMarks = marks.mine !== row.marks.mine || marks.problem !== row.marks.problem;
        row.reaction?.update(item);
        if (marks.problem && !row.marks.problem) options.say(marks.problem);
        if (
          !shownItem ||
          row.canAct !== canAct ||
          (item.status === "sending" && row.pending !== pending) ||
          hasNewMarks ||
          !sameMeta(item, shownItem)
        ) {
          row.meta.replaceChildren(...drawMeta(item, marks, canAct, pending));
          clearTimeout(row.delay);
          if (item.status === "sending" && !pending) {
            const status = row.meta.querySelector(".status")!;
            status.classList.add("sr-only");
            row.delay = setTimeout(() => status.classList.remove("sr-only"), 1000);
          }
        }
        row.marks = marks;
        row.item = item;
        row.canAct = canAct;
        row.pending = pending;
        if (rowAfter(previous) !== row.element) place(row.element, previous);
        previous = row.element;
      }
    },
  };
};
