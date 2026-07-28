// Pure scheduling logic for Log Pose.
//
// No DOM, no storage, no ambient clock: callers pass today's date key in. That
// keeps every function testable from node without mocks, lets the browser import
// the same file, and keeps logical days stable across timezones.
//
// Dates are local day keys ("YYYY-MM-DD") throughout, never timestamps. Because
// every field is zero-padded, string order equals chronological order, so a due
// check is a plain string comparison.

// ---------------------------------------------------------------- date keys

export function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDateKey(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day); // local midnight
}

export function addDays(key, offset) {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + offset);
  return toDateKey(date);
}

export function daysBetween(fromKey, toKey) {
  const milliseconds = parseDateKey(toKey) - parseDateKey(fromKey);
  // Math.round, not Math.floor: a span containing a daylight-saving transition
  // is 23 or 25 hours long, which would otherwise truncate to the wrong count.
  return Math.round(milliseconds / 86400000);
}

// ------------------------------------------------------------ box transitions

export const BOX_INTERVALS = [1, 2, 4, 8, 16];
export const MAX_BOX = BOX_INTERVALS.length;

export function intervalForBox(box) {
  return BOX_INTERVALS[box - 1];
}

// Card state is { box: 1..5, due: dateKey }; undefined means never seen.
// An unseen card behaves as box 1, so a first correct answer lands it in box 2.
export function answerCard(state, correct, todayKey) {
  if (!correct) return { box: 1, due: addDays(todayKey, 1) };
  const nextBox = Math.min((state ? state.box : 1) + 1, MAX_BOX);
  return { box: nextBox, due: addDays(todayKey, intervalForBox(nextBox)) };
}

// ------------------------------------------------------------ session queue

export const SESSION_CAP = 65;
export const REVIEW_BUFFER_DAYS = 7;
export const NEW_PER_DAY_MIN = 5;
export const NEW_PER_DAY_MAX = 30;

// Priority 1 and 2 are the scheduled core; priority 3 waits until the core is
// exhausted. Scoping this way is what keeps the daily load inside the agreed
// 10-15 minutes on a short runway.
function introductionScope(cards, states) {
  const unseen = cards.filter(card => !states[card.id]);
  const core = unseen.filter(card => card.priority <= 2);
  return core.length > 0 ? core : unseen;
}

export function newPerDay({ cards, states, todayKey, eventDateKey }) {
  const scope = introductionScope(cards, states);
  if (scope.length === 0) return 0;
  // max(1, ...) keeps this finite once the event date has passed; the clamp then
  // stops it from demanding the entire remaining deck in one day.
  const daysLeft = Math.max(1, daysBetween(todayKey, eventDateKey) - REVIEW_BUFFER_DAYS);
  const needed = Math.ceil(scope.length / daysLeft);
  return Math.min(NEW_PER_DAY_MAX, Math.max(NEW_PER_DAY_MIN, needed));
}

export function buildSession({ cards, states, todayKey, eventDateKey }) {
  const due = cards
    .filter(card => states[card.id] && states[card.id].due <= todayKey)
    .sort((a, b) => states[a.id].box - states[b.id].box || a.priority - b.priority);

  const limit = newPerDay({ cards, states, todayKey, eventDateKey });
  const fresh = introductionScope(cards, states)
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .slice(0, limit);

  // Overflow past the cap is not rescheduled or penalised: those cards stay due,
  // so they simply lead the next session.
  return [...due, ...fresh].slice(0, SESSION_CAP).map(card => card.id);
}

// --------------------------------------------------------- mastery + readiness

const PRIORITY_WEIGHT = { 1: 3, 2: 2, 3: 1 };

function cardMastery(state) {
  const box = state ? state.box : 1;
  return (box - 1) / (MAX_BOX - 1);
}

export function topicMastery({ cards, states }) {
  const buckets = {};
  for (const card of cards) {
    (buckets[card.topic] ||= []).push(cardMastery(states[card.id]));
  }
  return Object.fromEntries(
    Object.entries(buckets).map(([topic, values]) => [
      topic,
      Math.round((100 * values.reduce((sum, value) => sum + value, 0)) / values.length),
    ]),
  );
}

export function readiness({ cards, states }) {
  let weighted = 0;
  let total = 0;
  for (const card of cards) {
    const weight = PRIORITY_WEIGHT[card.priority] ?? 1;
    weighted += weight * cardMastery(states[card.id]);
    total += weight;
  }
  return total === 0 ? 0 : Math.round((100 * weighted) / total);
}

// A streak survives an unanswered today until midnight: its only job is to get
// her to open the app daily, and a streak that punishes a busy Tuesday is the
// thing people quit on.
export function streakFrom(answeredDays, todayKey) {
  const days = new Set(answeredDays);
  let cursor = days.has(todayKey) ? todayKey : addDays(todayKey, -1);
  let streak = 0;
  while (days.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

// ---------------------------------------------------------------- backup codec

const BACKUP_MAGIC = 'OP1';
const BACKUP_MAX_DELTA = 35; // the largest value one base36 character can hold

// Positional codec: two characters per card, in deck order. This is only sound
// because data/cards.json is append-only, which scripts/validate.js enforces.
// Keying by id instead would be ~16KB of text to paste rather than ~900 chars.
export function encodeBackup({ cards, states, deckVersion, baseDateKey }) {
  const payload = cards
    .map(card => {
      const state = states[card.id];
      if (!state) return '00';
      const delta = Math.min(BACKUP_MAX_DELTA, Math.max(0, daysBetween(baseDateKey, state.due)));
      return `${state.box}${delta.toString(36)}`;
    })
    .join('');
  return [BACKUP_MAGIC, deckVersion, baseDateKey, payload].join('|');
}

export function decodeBackup(code, { cards }) {
  const trimmed = (code ?? '').trim();
  if (!trimmed) throw new Error('That backup code is empty.');

  const parts = trimmed.split('|');
  if (parts[0] !== BACKUP_MAGIC) throw new Error('That is not a Log Pose backup code.');
  if (parts.length !== 4) {
    throw new Error('That backup code is malformed. Paste the whole thing, including every bar.');
  }

  const [, rawVersion, baseDateKey, payload] = parts;
  // The round-trip check rejects impossible calendar dates like 2026-02-30,
  // which the pattern alone would accept.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(baseDateKey) || toDateKey(parseDateKey(baseDateKey)) !== baseDateKey) {
    throw new Error('That backup code has an invalid date in it.');
  }
  if (payload.length % 2 !== 0) {
    throw new Error('That backup code looks truncated: it should hold an even number of characters.');
  }
  if (payload.length / 2 > cards.length) {
    throw new Error('That backup code is longer than the current deck, so it is not from this app.');
  }

  // Build into a fresh object and return it only once every character has
  // validated, so a bad code late in the payload cannot half-apply.
  const states = {};
  const coveredCount = payload.length / 2;
  for (let index = 0; index < coveredCount; index++) {
    const boxChar = payload[index * 2];
    const deltaChar = payload[index * 2 + 1];
    if (!/^[0-5]$/.test(boxChar)) {
      throw new Error(`That backup code has an invalid box value at card ${index + 1}.`);
    }
    if (!/^[0-9a-z]$/.test(deltaChar)) {
      throw new Error(`That backup code has an invalid character at card ${index + 1}.`);
    }
    if (boxChar === '0') continue; // unseen
    states[cards[index].id] = {
      box: Number(boxChar),
      due: addDays(baseDateKey, parseInt(deltaChar, 36)),
    };
  }

  return {
    states,
    baseDateKey,
    deckVersion: Number(rawVersion),
    coveredCount,
    uncoveredCount: cards.length - coveredCount,
  };
}
