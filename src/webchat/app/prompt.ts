/** A question of the business with its answers to choose from inline in the text: reply buttons, list, calendar or rating. */
import { h } from "../../core/dom";
import type { Actions, Choice } from "../actions";
import { calendar, optionsOf, STALE_TEXT } from "../actions";
import type { ChatItem, Option } from "../conversation";
import type { Content } from "../conversation/message";
import { APP_TEXT } from "../strings";
import { createCalendarView } from "./calendar-view";
import { formatted } from "./format";
import type { Shown } from "./shown";
import { activeIn, button } from "./ui";

export type PromptContent = Extract<Content, { type: "prompt" }>;

export interface PromptOptions {
  actions: Pick<Actions, "choice" | "choose">;
  say(text: string): void;
  /** Called right before an option is chosen (with its element), or with null if choosing was declined. */
  onPick?: (source: HTMLElement | null) => void;
}

const words = (className: string, text: string | null): Node[] =>
  text ? [h("p", { className, attrs: { dir: "auto" } }, formatted(text))] : [];

const TEXT_OF = { stale: STALE_TEXT, failed: APP_TEXT.choiceFailed };
let nextSectionId = 0;

export const createPrompt = (first: ChatItem, content: PromptContent, options: PromptOptions): Shown => {
  const { actions, say } = options;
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
  let pickedHere = false;

  const choose = (optionId: string, source: HTMLElement) => {
    if (!item.id || !actions.choice(item)?.canChoose) return;
    pickedHere = true;
    options.onPick?.(source);
    if (!actions.choose(item.id, optionId)) options.onPick?.(null);
  };
  const optionRow = ({ id, title, description }: Option) => {
    const element = button("choice", "", () => choose(id, element));
    element.append(h("span", { className: "choice-title", attrs: { dir: "auto" }, text: title }));
    if (description) element.append(h("span", { className: "choice-more", attrs: { dir: "auto" }, text: description }));
    return element;
  };

  const groupLabel =
    question.kind === "list"
      ? question.button || APP_TEXT.choose
      : question.kind === "date_picker"
        ? APP_TEXT.chooseDate
        : APP_TEXT.answers;
  const buildChoices = (): Node[] => {
    if (question.kind === "list") {
      return question.sections.map(({ title, options: rows }) => {
        const id = `section-${++nextSectionId}`;
        return h("div", { className: "section", attrs: { role: "group", ...(title && { "aria-labelledby": id }) } }, [
          ...(title ? [h("h3", { attrs: { id, dir: "auto" }, text: title })] : []),
          ...rows.map(optionRow),
        ]);
      });
    }
    if (question.kind === "date_picker") return [createCalendarView(months!, question.timeZone, choose)!.element];
    return question.options.map(optionRow);
  };

  const group = h("div", {
    className: "choices",
    attrs: { role: "group", "aria-label": groupLabel },
  });
  const notice = h("p", { className: "choice-notice", attrs: { lang: "en" } });
  notice.hidden = true;

  const titleOf = (optionId: string | null) => optionsOf(question).find(({ id }) => id === optionId)?.title ?? "";
  const draw = () => {
    const before = choice;
    choice = actions.choice(item);
    const { canChoose = false, selectedOptionId = null, notice: problem = null, state = "closed" } = choice ?? {};
    const hadFocus = !group.hidden && group.contains(activeIn(group));
    // Choices exist in the DOM only while they can be chosen; an answered or closed question shows only its words
    if (canChoose && !group.childElementCount) group.replaceChildren(...buildChoices());
    else if (!canChoose && group.childElementCount) group.replaceChildren();
    group.hidden = !canChoose;
    notice.hidden = !problem;
    notice.textContent = problem ? TEXT_OF[problem] : "";
    if (problem && before && before.notice !== problem) say(TEXT_OF[problem]);
    if (hadFocus && !canChoose && before?.state === "open" && state === "answered" && !pickedHere) {
      say(APP_TEXT.answeredElsewhere(titleOf(selectedOptionId)));
    }
    pickedHere = false;
  };
  draw();

  const isInlineHeard = question.kind === "button" || question.kind === "csat";
  return {
    nodes: [
      ...words("prompt-header", content.header),
      ...words("", content.body),
      group,
      notice,
      ...words("prompt-footer", content.footer),
    ],
    heard: [content.header, content.body, ...(isInlineHeard ? question.options.map(({ title }) => title) : [])]
      .filter(Boolean)
      .join("\n"),
    update(next) {
      item = next;
      draw();
    },
  };
};
