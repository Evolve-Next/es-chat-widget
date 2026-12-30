import { h } from "../../core/dom";
import type { ChatItem } from "../conversation";
import { APP_TEXT } from "../strings";
import { renderContent } from "./content";

export interface MessageList {
  /** The list itself. */
  element: HTMLElement;
  /** Makes the list show these. Without `canAct` a failed message only says so: nothing can be sent any more. Elements of messages that stay are kept, and so are focus and selection in them. */
  update(items: ChatItem[], canAct: boolean): void;
  /** The element of a message that is shown. */
  find(key: string): HTMLElement | undefined;
}

export interface MessageListOptions {
  businessName: string;
  whatsapp: () => HTMLElement | null;
  retry(key: string): void;
  /** Puts the text of a failed message back into the message field. */
  edit(item: ChatItem): void;
}

/**
 * Rows are kept in groups of about this many. The browser then skips the groups that did not change: with 2,000 messages
 * a new one costs it 5 ms and not 30.
 */
const GROUP_SIZE = 50;

interface Row {
  element: HTMLElement;
  body: HTMLElement;
  meta: HTMLElement;
  /** What it shows. */
  item: ChatItem | null;
  canAct: boolean;
}

/** The engine makes new items each time, but keeps the content of a message that did not change. */
const sameContent = ({ content }: ChatItem, other: ChatItem) =>
  content === other.content || JSON.stringify(content) === JSON.stringify(other.content);
const sameMeta = (item: ChatItem, other: ChatItem) =>
  (["createdAt", "status", "failure", "canRetry"] as const).every((name) => item[name] === other[name]) &&
  item.reactions.visitor === other.reactions.visitor &&
  item.reactions.business === other.reactions.business;

/** Only the time for today, else with the date: a chat can go on for weeks. */
const when = (createdAt: string): HTMLElement | null => {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  const isToday = date.toDateString() === new Date().toDateString();
  const day: Intl.DateTimeFormatOptions = isToday ? {} : { day: "numeric", month: "short" };
  const text = date.toLocaleString("en", { ...day, hour: "numeric", minute: "2-digit" });
  return h("time", { attrs: { datetime: createdAt }, text });
};

const textButton = (label: string, onClick: () => void) => {
  const button = h("button", { className: "text-button", attrs: { type: "button" }, text: label });
  button.addEventListener("click", onClick);
  return button;
};

export const createMessageList = (options: MessageListOptions): MessageList => {
  const element = h("div", { className: "messages" });
  const rows = new Map<string, Row>();

  const create = (item: ChatItem, canAct: boolean): Row => {
    // Who wrote it: seen by its side and colour, and heard
    const author = item.sender === "visitor" ? APP_TEXT.you : options.businessName;
    const body = h("div", { className: "bubble", attrs: { dir: "auto", lang: "" } });
    const meta = h("div", { className: "meta" });
    const row = h("div", { className: `message ${item.sender}` }, [
      h("span", { className: "sr-only", text: `${author}: ` }),
      body,
      meta,
    ]);
    return { element: row, body, meta, item: null, canAct };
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

  const drawMeta = (item: ChatItem, canAct: boolean): Node[] => {
    const { status, failure, key, reactions } = item;
    const nodes: Node[] = [];
    for (const side of ["visitor", "business"] as const) {
      const emoji = reactions[side];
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
      return nodes;
    }
    nodes.push(h("span", { className: "failure", text: APP_TEXT.failures[failure ?? ""] ?? APP_TEXT.status.failed }));
    if (!canAct) return nodes;
    if (item.canRetry) nodes.push(textButton(APP_TEXT.retry, () => options.retry(key)));
    if (item.content.type === "text") nodes.push(textButton(APP_TEXT.edit, () => options.edit(item)));
    const whatsapp = failure === "VERIFICATION_FAILED" ? options.whatsapp() : null;
    if (whatsapp) nodes.push(whatsapp);
    return nodes;
  };

  return {
    element,
    find: (key) => rows.get(key)?.element,
    update(items, canAct) {
      const shown = new Set(items.map(({ key }) => key));
      for (const [key, row] of rows) {
        if (shown.has(key)) continue;
        take(row.element);
        rows.delete(key);
      }
      let previous: Element | null = null;
      for (const item of items) {
        let row = rows.get(item.key);
        if (!row) rows.set(item.key, (row = create(item, canAct)));
        const { item: shownItem } = row;
        if (!shownItem || !sameContent(item, shownItem)) row.body.replaceChildren(...renderContent(item.content));
        if (!shownItem || row.canAct !== canAct || !sameMeta(item, shownItem)) {
          row.meta.replaceChildren(...drawMeta(item, canAct));
        }
        row.item = item;
        row.canAct = canAct;
        if (rowAfter(previous) !== row.element) place(row.element, previous);
        previous = row.element;
      }
    },
  };
};
