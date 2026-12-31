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
  update(items: ChatItem[], canAct: boolean): void;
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
  meta: HTMLElement;
  shown: Shown | null;
  /** On messages of the business. */
  reaction: ReactionControl | null;
  marks: ReturnType<Reactions["marks"]>;
  /** What it shows. */
  item: ChatItem | null;
  canAct: boolean;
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

const isReplyContent = ({ content }: ChatItem) =>
  content.type === "reply" || (content.type === "outgoing" && content.submission.type === "interactive");

const isHeadingContent = (item: ChatItem) =>
  item.sender === "visitor" &&
  (item.content.type === "text" ||
    isReplyContent(item) ||
    (item.content.type === "outgoing" && item.content.submission.type === "text"));

const headingWords = (item: ChatItem, body: HTMLElement): string => {
  const { content } = item;
  if (content.type === "text") return content.text;
  if (content.type === "reply") return content.title;
  if (content.type === "outgoing" && content.submission.type === "text") return content.submission.text.body;
  return body.textContent ?? "";
};

/** Only the time for today, else with the date: a chat can go on for weeks. */
const when = (createdAt: string): HTMLElement | null => {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return h("time", { attrs: { datetime: createdAt }, text: momentText(date.getTime()) });
};

const textButton = (label: string, onClick: () => void) => button("text-button", label, onClick);

export const createMessageList = (options: MessageListOptions): MessageList => {
  const element = h("div", { className: "messages" });
  const rows = new Map<string, Row>();

  const create = (item: ChatItem, canAct: boolean): Row => {
    // Who wrote it: seen by its typography, and heard
    const author = item.sender === "visitor" ? APP_TEXT.you : options.businessName;
    const body = h("div", { className: "bubble", attrs: { dir: "auto", lang: "" } });
    const meta = h("div", { className: "meta" });
    const reaction = item.sender === "business" ? options.reactions.control() : null;
    const row = h("div", { className: `message ${item.sender}` }, [
      h("span", { className: "sr-only", text: `${author}: ` }),
      body,
      ...(reaction ? [reaction.button] : []),
      meta,
    ]);
    const marks = { mine: null, problem: null };
    return { element: row, body, meta, shown: null, reaction, marks, item: null, canAct, isPast: false };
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

  const drawMeta = (item: ChatItem, { mine, problem }: Row["marks"], canAct: boolean): Node[] => {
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
      const time = when(item.createdAt);
      if (time) nodes.push(time);
      if (status) {
        nodes.push(
          h("span", { attrs: { "aria-hidden": "true" }, text: "·" }),
          h("span", { className: "status", text: APP_TEXT.status[status] }),
        );
      }
      if (problem) nodes.push(h("span", { className: "failure", text: problem }));
      return nodes;
    }
    nodes.push(h("span", { className: "failure", text: APP_TEXT.failures[failure ?? ""] ?? APP_TEXT.status.failed }));
    if (!canAct) return nodes;
    if (item.canRetry) nodes.push(textButton(APP_TEXT.retry, () => options.retry(key)));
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
      for (const { shown } of rows.values()) shown?.pause?.();
    },
    update(items, canAct) {
      const shown = new Set(items.map(({ key }) => key));
      for (const [key, row] of rows) {
        if (shown.has(key)) continue;
        row.shown?.close?.();
        take(row.element);
        rows.delete(key);
      }
      // Everything strictly before the latest Visitor message gets the quiet past colour
      let turnIndex = -1;
      for (let index = items.length - 1; index >= 0; index--) {
        if (items[index]!.sender === "visitor") {
          turnIndex = index;
          break;
        }
      }
      // There can be thousands of rows: each does something only when it has to
      let previous: Element | null = null;
      for (const [index, item] of items.entries()) {
        let row = rows.get(item.key);
        if (!row) rows.set(item.key, (row = create(item, canAct)));
        const { item: shownItem } = row;
        if (!row.shown || !shownItem || !sameContent(item, shownItem)) {
          row.shown?.close?.();
          row.shown = options.render(item);
          row.body.replaceChildren(...row.shown.nodes);
          if (item.sender === "visitor") {
            const heading = isHeadingContent(item);
            row.element.classList.toggle("heading", heading);
            row.element.classList.toggle("reply", isReplyContent(item));
            row.element.classList.toggle("long", heading && [...headingWords(item, row.body)].length > LONG_HEADING);
          }
        } else {
          row.shown.update?.(item);
        }
        const isPast = turnIndex > 0 && index < turnIndex;
        if (row.isPast !== isPast) {
          row.isPast = isPast;
          row.element.classList.toggle("past", isPast);
        }
        const marks = options.reactions.marks(item);
        const hasNewMarks = marks.mine !== row.marks.mine || marks.problem !== row.marks.problem;
        row.reaction?.update(item);
        if (marks.problem && !row.marks.problem) options.say(marks.problem);
        if (!shownItem || row.canAct !== canAct || hasNewMarks || !sameMeta(item, shownItem)) {
          row.meta.replaceChildren(...drawMeta(item, marks, canAct));
        }
        row.marks = marks;
        row.item = item;
        row.canAct = canAct;
        if (rowAfter(previous) !== row.element) place(row.element, previous);
        previous = row.element;
      }
    },
  };
};
