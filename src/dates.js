'use strict';
const DAY = 864e5;
const RE = /^\d{4}-\d{2}-\d{2}$/;

// A real calendar date written YYYY-MM-DD (2026-02-31 is not one).
function isDate(s) {
  if (typeof s !== 'string' || !RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
// "Today" in the temple's time zone, so the day changes at local midnight, not at UTC midnight.
const today = (ms, tz = 'UTC') =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

module.exports = { isDate, addDays, today };
