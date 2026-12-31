import { h } from "../../core/dom";
import type { Calendar } from "../actions";
import { NEXT_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { iconButton } from "./ui";

/** A Sunday. */
const SUNDAY = Date.UTC(2023, 0, 1);
const DAY_MS = 86_400_000;
const inEnglish = (time: number, options: Intl.DateTimeFormatOptions) =>
  new Date(time).toLocaleString("en", { ...options, timeZone: "UTC" });

/**
 * One month at a time, with the offered days as buttons. Of these one is reached with Tab, the others with the arrow
 * keys: left and right to the next offered day, up and down about a week, also into another month.
 */
export const createCalendarView = (
  months: Calendar[],
  onPick: (optionId: string) => void,
  say: (text: string) => void,
) => {
  if (!months.length) return null;
  const days = months.flatMap((month, index) =>
    month.days.flatMap(({ date, option }) => (option ? [{ date, option, month: index }] : [])),
  );
  const buttons = new Map<string, HTMLButtonElement>();
  let current = 0;

  const title = h("p", { className: "month" });
  const table = h("table", { attrs: { role: "grid" } });
  const back = iconButton("icon-button back", APP_TEXT.previousMonth, NEXT_PATH, () => turn(-1));
  const forward = iconButton("icon-button", APP_TEXT.nextMonth, NEXT_PATH, () => turn(1));
  const nav = h("div", { className: "month-nav" }, [back, title, forward]);

  const draw = () => {
    const month = months[current]!;
    const first = Date.UTC(month.year, month.month - 1, 1);
    title.textContent = inEnglish(first, { month: "long", year: "numeric" });
    table.setAttribute("aria-label", title.textContent);
    // Not `disabled`: focus would be lost when the last month is reached
    back.setAttribute("aria-disabled", String(current === 0));
    forward.setAttribute("aria-disabled", String(current === months.length - 1));
    buttons.clear();
    const cells = month.days.map(({ date, day, option }) => {
      if (!option) return h("td", { attrs: { "aria-disabled": "true" } }, [h("span", { text: String(day) })]);
      const button = h("button", {
        className: "day",
        // The day as the business writes it
        attrs: { type: "button", "aria-label": `${day}, ${option.title}`, tabindex: buttons.size ? "-1" : "0" },
        text: String(day),
      });
      button.addEventListener("click", () => onPick(option.id));
      buttons.set(date, button);
      return h("td", {}, [button]);
    });
    const row = [...Array.from({ length: month.firstWeekday }, () => h("td")), ...cells];
    const weeks = Array.from({ length: Math.ceil(row.length / 7) }, (_, week) =>
      h("tr", {}, row.slice(week * 7, week * 7 + 7)),
    );
    const names = Array.from({ length: 7 }, (_, index) =>
      h("th", { attrs: { scope: "col" }, text: inEnglish(SUNDAY + index * DAY_MS, { weekday: "short" }) }),
    );
    table.replaceChildren(h("thead", {}, [h("tr", {}, names)]), h("tbody", {}, weeks));
  };
  const turn = (by: number) => {
    if (!months[current + by]) return;
    current += by;
    draw();
    say(title.textContent);
  };
  const goTo = (index: number) => {
    const day = days[index];
    if (!day) return;
    if (day.month !== current) {
      current = day.month;
      draw();
    }
    for (const [date, button] of buttons) button.tabIndex = date === day.date ? 0 : -1;
    buttons.get(day.date)?.focus();
  };

  /** The offered day at least a week from this one, in one direction. */
  const weekFrom = (at: number, step: 1 | -1) => {
    const day = Date.parse(days[at]!.date);
    let to = at + step;
    while (days[to] && Math.abs(Date.parse(days[to]!.date) - day) < 7 * DAY_MS) to += step;
    return days[to] ? to : at + step;
  };
  const handleKey = (event: KeyboardEvent) => {
    const target = event.composedPath()[0];
    const at = days.findIndex(({ date }) => buttons.get(date) === target);
    if (at < 0) return false;
    const next = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: weekFrom(at, 1),
      ArrowUp: weekFrom(at, -1),
      Home: 0,
      End: days.length - 1,
    }[event.key];
    if (next === undefined) return false;
    event.preventDefault();
    goTo(next);
    return true;
  };

  nav.classList.toggle("single", months.length === 1);
  draw();
  return {
    // English throughout, also on a page that reads from right to left
    element: h("div", { className: "calendar", attrs: { dir: "ltr" } }, [nav, table]),
    handleKey,
    first: () => buttons.values().next().value ?? null,
  };
};
