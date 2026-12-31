import { h } from "../../core/dom";
import type { Calendar } from "../actions";
import { APP_TEXT } from "../strings";

/** A Sunday. */
const SUNDAY = Date.UTC(2023, 0, 1);
const DAY_MS = 86_400_000;
const inEnglish = (time: number, options: Intl.DateTimeFormatOptions) =>
  new Date(time).toLocaleString("en", { ...options, timeZone: "UTC" });

/**
 * Every offered month in the text, showing only the weeks that have an offered day, followed by the time zone line.
 * Offered days are buttons with roving tabindex; arrow keys move across all offered days and months via `handleCalendarKey`.
 */
export const createCalendarView = (months: Calendar[], timeZone: string, onPick: (optionId: string) => void) => {
  if (!months.length) return null;
  const weekdayNames = Array.from({ length: 7 }, (_, index) =>
    inEnglish(SUNDAY + index * DAY_MS, { weekday: "short" }),
  );

  let isFirst = true;
  const blocks: HTMLElement[] = [];
  for (const month of months) {
    const first = Date.UTC(month.year, month.month - 1, 1);
    const title = inEnglish(first, { month: "long", year: "numeric" });
    const offeredWeeks = [
      ...new Set(
        month.days.flatMap(({ day, option }) => (option ? [Math.floor((day + month.firstWeekday - 1) / 7)] : [])),
      ),
    ].sort((a, b) => a - b);

    const rows = offeredWeeks.map((week) => {
      const cells = Array.from({ length: 7 }, (_, column) => {
        const dayNumber = week * 7 + column - month.firstWeekday + 1;
        const entry = dayNumber >= 1 && dayNumber <= month.days.length ? month.days[dayNumber - 1] : undefined;
        if (!entry) return h("td");
        if (!entry.option) {
          return h("td", { attrs: { "aria-disabled": "true" } }, [
            h("span", { className: "day-off", text: String(entry.day) }),
          ]);
        }
        const { option } = entry;
        const button = h("button", {
          className: "day",
          // The day as the business writes it
          attrs: {
            type: "button",
            "data-date": entry.date,
            "aria-label": `${entry.day}, ${option.title}`,
            tabindex: isFirst ? "0" : "-1",
          },
          text: String(entry.day),
        });
        isFirst = false;
        button.addEventListener("click", () => onPick(option.id));
        return h("td", {}, [button]);
      });
      return h("tr", {}, cells);
    });

    const head = h("thead", {}, [
      h(
        "tr",
        {},
        weekdayNames.map((name) => h("th", { attrs: { scope: "col" }, text: name })),
      ),
    ]);
    const table = h("table", { attrs: { role: "grid", "aria-label": title } }, [head, h("tbody", {}, rows)]);
    blocks.push(h("h3", { className: "month", text: title }), table);
  }

  const zone = h("p", { className: "zone", attrs: { dir: "ltr" }, text: APP_TEXT.timeZone(timeZone) });
  // English throughout, also on a page that reads from right to left
  return { element: h("div", { className: "calendar", attrs: { dir: "ltr" } }, [...blocks, zone]) };
};

/** Handles arrow, Home and End keys when focus is on a day button inside an inline calendar. */
export const handleCalendarKey = (event: KeyboardEvent): boolean => {
  const target = event.composedPath()[0];
  if (!(target instanceof HTMLButtonElement) || !target.classList.contains("day")) return false;
  const calendar = target.closest(".calendar");
  if (!calendar) return false;
  const buttons = [...calendar.querySelectorAll<HTMLButtonElement>("button.day")];
  const at = buttons.indexOf(target);
  if (at < 0) return false;

  const weekFrom = (step: 1 | -1) => {
    const day = Date.parse(buttons[at]!.dataset.date!);
    let to = at + step;
    while (buttons[to] && Math.abs(Date.parse(buttons[to]!.dataset.date!) - day) < 7 * DAY_MS) to += step;
    return buttons[to] ? to : at + step;
  };
  const next = {
    ArrowRight: at + 1,
    ArrowLeft: at - 1,
    ArrowDown: weekFrom(1),
    ArrowUp: weekFrom(-1),
    Home: 0,
    End: buttons.length - 1,
  }[event.key];
  if (next === undefined) return false;
  event.preventDefault();
  const destination = buttons[next];
  if (!destination) return true;
  for (const button of buttons) button.tabIndex = button === destination ? 0 : -1;
  destination.focus();
  return true;
};
