import type { Option, Question } from "../conversation";

export interface CalendarDay {
  /** `2027-01-07`, in the time zone of the business. */
  date: string;
  day: number;
  /** null: not offered, show it as disabled. */
  option: Option | null;
}

/** One month to draw. */
export interface Calendar {
  year: number;
  /** From 1. */
  month: number;
  /** The weekday of day 1: 0 is Sunday. */
  firstWeekday: number;
  days: CalendarDay[];
}

type DateQuestion = Extract<Question, { kind: "date_picker" }>;

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** Its place on the calendar; null for a day that does not exist, such as February 30. */
const parse = (date: string) => {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) ?? [];
  const time = new Date(`${year}-${month}-${day}T00:00:00Z`);
  return time.getTime() && time.getUTCDate() === Number(day) ? { year: Number(year), month: Number(month) } : null;
};

/**
 * The months in which the business offers a day, in order. The API worked out weekdays, holidays and availability: only
 * the offered days can be chosen. A date is a day at the business, wherever the Visitor is, so no clock is asked.
 */
export const calendar = ({ dates }: DateQuestion): Calendar[] => {
  const offered = new Map<string, Option>();
  const months = new Map<string, { year: number; month: number }>();
  for (const { date, ...option } of dates) {
    const place = parse(date);
    if (!place || offered.has(date)) continue;
    offered.set(date, option);
    months.set(date.slice(0, 7), place);
  }
  return [...months]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, { year, month }]) => ({
      year,
      month,
      firstWeekday: new Date(`${name}-01T00:00:00Z`).getUTCDay(),
      days: Array.from({ length: new Date(Date.UTC(year, month, 0)).getUTCDate() }, (_, index) => {
        const date = `${name}-${twoDigits(index + 1)}`;
        return { date, day: index + 1, option: offered.get(date) ?? null };
      }),
    }));
};
