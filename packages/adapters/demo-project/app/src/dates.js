// Dates are plain text, YYYY-MM-DD, so they sort by themselves and have no time zone.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const LONG = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

const pad = (number) => String(number).padStart(2, '0');
const utc = (date) => new Date(`${date}T00:00:00Z`);

/** Today where the person is. */
export function today(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return `${year}-${pad(month)}-${pad(day + days)}`;
}

/** Reads "today", "tomorrow", "friday", "in 3 days" or a date. Null when it can't. */
export function parseDate(words, from) {
  const text = words.trim().toLowerCase();
  if (text === 'today') return from;
  if (text === 'tomorrow') return addDays(from, 1);

  const ahead = /^in (\d{1,3}) days?$/.exec(text);
  if (ahead) return addDays(from, Number(ahead[1]));

  const weekday = DAYS.indexOf(text);
  if (weekday >= 0) return addDays(from, (weekday - utc(from).getUTCDay() + 7) % 7 || 7);

  return isDate(text) ? text : null;
}

function isDate(text) {
  const date = utc(text);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) && text.length === 10;
}

/** For example "Friday 6 March". */
export function formatDay(date) {
  return LONG.format(utc(date)).replace(',', '');
}
