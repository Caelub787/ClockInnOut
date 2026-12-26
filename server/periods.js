// Pay period math on plain YYYY-MM-DD dates
const DAY = 86_400_000;
const parse = (d) => new Date(d + 'T00:00:00Z');
const fmt = (d) => d.toISOString().slice(0, 10);
const ymd = (y, m, d) => fmt(new Date(Date.UTC(y, m, d)));

export const addDays = (d, n) => fmt(new Date(+parse(d) + n * DAY));
export const weekday = (d) => parse(d).getUTCDay();

export function periodFor(biz, day) {
  const d = parse(day);
  const [y, m, dom] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  switch (biz.pay_period) {
    case 'weekly': {
      const start = addDays(day, -((d.getUTCDay() - biz.period_day + 7) % 7));
      return { start, end: addDays(start, 6) };
    }
    case 'biweekly': {
      const diff = Math.round((d - parse(biz.period_anchor)) / DAY);
      const start = addDays(biz.period_anchor, Math.floor(diff / 14) * 14);
      return { start, end: addDays(start, 13) };
    }
    case 'semimonthly':
      return dom <= 15
        ? { start: ymd(y, m, 1), end: ymd(y, m, 15) }
        : { start: ymd(y, m, 16), end: ymd(y, m + 1, 0) };
    default: {
      const first = dom >= biz.period_day ? m : m - 1;
      return { start: ymd(y, first, biz.period_day), end: ymd(y, first + 1, biz.period_day - 1) };
    }
  }
}
