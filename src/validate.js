'use strict';
const { HttpError } = require('./http');

const bad = (message) => new HttpError(400, message, 'bad_request');

function int(v, min, max, name) {
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${name} must be a whole number from ${min} to ${max}.`);
  return v;
}
function flag(v, name) {
  if (v !== 0 && v !== 1 && typeof v !== 'boolean') throw bad(`${name} must be true or false.`);
  return v === true || v === 1 ? 1 : 0;
}
function text(v, min, max, name) {
  if (typeof v !== 'string') throw bad(`${name} must be text.`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw bad(`${name} must be ${min === 0 ? 'at most' : min + ' to'} ${max} characters.`);
  return t;
}
// Refuse fields we do not know, so typos and attempts to sneak in extra data fail loudly.
function onlyKeys(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Send a JSON object.');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw bad(`Unknown field: ${k}.`);
  return body;
}
module.exports = { bad, int, flag, text, onlyKeys };
