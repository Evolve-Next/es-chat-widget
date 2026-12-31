/** A question of the business with its answers to choose from: reply buttons, a list, a calendar or a rating. */
import { h } from "../../core/dom";
import type { Actions, Choice } from "../actions";
import { calendar, optionsOf, STALE_TEXT } from "../actions";
import type { ChatItem, Option } from "../conversation";
import type { Content } from "../conversation/message";
import { CHECK_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { createCalendarView } from "./calendar-view";
import { formatted } from "./format";
import type { Overlay } from "./overlay";
import type { Shown } from "./shown";
import { button, glyph } from "./ui";

export type PromptContent = Extract<Content, { type: "prompt" }>;

export interface PromptOptions {
  actions: Pick<Actions, "choice" | "choose">;
  /** For a list and for a calendar. */
  sheet: Overlay;
  say(text: string): void;
}

const words = (className: string, text: string | null): Node[] =>
  text ? [h("p", { className, attrs: { dir: "auto" } }, formatted(text))] : [];

/** Marks the answer: seen by its colour and a tick, and heard. */
const mark = (element: HTMLElement, isChosen: boolean) => {
  if (element.classList.contains("chosen") === isChosen) return;
  element.classList.toggle("chosen", isChosen);
  if (isChosen) {
    element.prepend(glyph(CHECK_PATH));
    element.append(h("span", { className: "sr-only", text: ` (${APP_TEXT.chosen})` }));
  } else {
    element.querySelector("svg")?.remove();
    element.querySelector(".sr-only")?.remove();
  }
};

const TEXT_OF = { stale: STALE_TEXT, failed: APP_TEXT.choiceFailed };

export const createPrompt = (first: ChatItem, content: PromptContent, options: PromptOptions): Shown => {
  const { actions, sheet, say } = options;
  const { question } = content;
  const months = question.kind === "date_picker" ? calendar(question) : null;
  if (months && !months.length) {
    return {
      nodes: [...words("", content.body), h("p", { attrs: { lang: "en" }, text: APP_TEXT.unknown })],
      heard: [content.body, APP_TEXT.unknown].join("\n"),
    };
  }
  let item = first;
  let choice: Choice | null = null;
  /** Its list or calendar is open. */
  let isOpen = false;

  const choose = (optionId: string) => {
    if (choice?.canChoose && item.id) actions.choose(item.id, optionId);
  };
  const optionButton = ({ id, title }: Option) => {
    const element = button("option", "", () => choose(id));
    element.append(h("span", { attrs: { dir: "auto" }, text: title }));
    return element;
  };

  const pick = (optionId: string) => {
    choose(optionId);
    sheet.close();
  };
  const listBody = (): Node[] =>
    question.kind !== "list"
      ? []
      : question.sections.map(({ title, options: rows }, index) => {
          const id = `section-${index}`;
          const list = rows.map((row) => {
            const element = button("row", "", () => pick(row.id));
            element.append(h("span", { className: "row-title", attrs: { dir: "auto" }, text: row.title }));
            if (row.description) element.append(h("span", { attrs: { dir: "auto" }, text: row.description }));
            return element;
          });
          return h("div", { className: "section", attrs: { role: "group", ...(title && { "aria-labelledby": id }) } }, [
            ...(title ? [h("h3", { attrs: { id, dir: "auto" }, text: title })] : []),
            ...list,
          ]);
        });
  const openSheet = () => {
    if (!choice?.canChoose) return;
    isOpen = true;
    const onClose = () => (isOpen = false);
    if (question.kind === "date_picker" && months) {
      const view = createCalendarView(months, pick, say)!;
      const zone = h("p", { className: "zone", attrs: { dir: "ltr" }, text: APP_TEXT.timeZone(question.timeZone) });
      const { handleKey } = view;
      sheet.open(
        { title: APP_TEXT.chooseDate, body: [view.element, zone], focus: view.first(), handleKey, onClose },
        opener,
      );
    } else {
      const body = listBody();
      const focus = (body[0] as HTMLElement | undefined)?.querySelector("button");
      sheet.open({ title: opener.textContent, body, focus, onClose }, opener);
    }
  };

  const opener = button(
    "option opener",
    (question.kind === "list" && question.button) || (question.kind === "list" ? APP_TEXT.choose : APP_TEXT.chooseDate),
    openSheet,
  );
  opener.setAttribute("aria-haspopup", "dialog");
  const isInline = question.kind === "button" || question.kind === "csat";
  const buttons = new Map(isInline ? question.options.map((option) => [option.id, optionButton(option)]) : []);
  /** What was picked from the list or the calendar. */
  const picked = h("p", { className: "option" });
  picked.hidden = true;
  const notice = h("p", { className: "choice-notice", attrs: { lang: "en" } });
  notice.hidden = true;

  const group = h(
    "div",
    {
      className: `options${question.kind === "csat" ? " in-rows" : ""}`,
      attrs: { role: "group", "aria-label": APP_TEXT.answers },
    },
    isInline ? [...buttons.values()] : [opener, picked],
  );

  const titleOf = (optionId: string | null) => optionsOf(question).find(({ id }) => id === optionId)?.title ?? "";
  const draw = () => {
    const before = choice;
    choice = actions.choice(item);
    const { canChoose = false, selectedOptionId = null, notice: problem = null, state = "closed" } = choice ?? {};
    // Not `disabled`: focus stays where the Visitor chose
    for (const element of [opener, ...buttons.values()]) element.setAttribute("aria-disabled", String(!canChoose));
    for (const [id, element] of buttons) mark(element, id === selectedOptionId);
    if (!isInline && picked.hidden === (selectedOptionId !== null)) {
      picked.classList.remove("chosen");
      picked.replaceChildren(h("span", { attrs: { dir: "auto" }, text: titleOf(selectedOptionId) }));
      picked.hidden = selectedOptionId === null;
      mark(picked, !picked.hidden);
    } else if (!isInline && selectedOptionId && before?.selectedOptionId !== selectedOptionId) {
      picked.querySelector("[dir]")!.textContent = titleOf(selectedOptionId);
    }
    notice.hidden = !problem;
    notice.textContent = problem ? TEXT_OF[problem] : "";
    const isOver = isOpen && !canChoose;
    // Before anything is said: nobody would hear it from a list that closes
    if (isOver) sheet.close();
    if (problem && before && before.notice !== problem) say(TEXT_OF[problem]);
    // Another tab was faster
    if (isOver && state === "answered") say(APP_TEXT.answeredElsewhere(titleOf(selectedOptionId)));
  };
  draw();

  return {
    nodes: [
      ...words("prompt-header", content.header),
      ...words("", content.body),
      group,
      notice,
      ...words("prompt-footer", content.footer),
    ],
    heard: [content.header, content.body, ...(isInline ? question.options.map(({ title }) => title) : [])]
      .filter(Boolean)
      .join("\n"),
    update(next) {
      item = next;
      draw();
    },
    close() {
      if (isOpen) sheet.close();
    },
  };
};
