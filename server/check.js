// Small helpers for checking what the browser sends us
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const bad = (message) => new HttpError(400, message);

export function id(value, label = 'item') {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, `That ${label} was not found.`);
  return n;
}

export function text(value, label, max = 80, required = true) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw bad(`${label} is not valid.`);
  value = value.trim();
  if (required && !value) throw bad(`${label} can't be empty.`);
  if (value.length > max) throw bad(`${label} is too long.`);
  return value;
}

export function oneOf(value, options, label) {
  if (!options.includes(value)) throw bad(`Pick a valid ${label}.`);
  return value;
}

export function int(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${label} is not valid.`);
  return value;
}

export const cents = (value) => int(value, 0, 10_000_000, 'The pay amount');

export function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad('That date is not valid.');
  const d = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(+d) || d.toISOString().slice(0, 10) !== value) throw bad('That date is not valid.');
  return value;
}

export function clockTime(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw bad('That time is not valid.');
  return value;
}

// A date and time as read off the wall clock where the business is
export function wallTime(value) {
  if (typeof value !== 'string' || value.length !== 16 || value[10] !== 'T') throw bad('That time is not valid.');
  date(value.slice(0, 10));
  clockTime(value.slice(11));
  return value;
}
