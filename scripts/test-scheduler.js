// Tests for the scheduling core. Run: node scripts/test-scheduler.js
//
// Everything here is a pure function over plain objects, so there are no mocks,
// no fixtures, and no clock stubbing: "today" is always an argument.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toDateKey, parseDateKey, addDays, daysBetween,
  intervalForBox, answerCard, BOX_INTERVALS, MAX_BOX,
  newPerDay, buildSession, SESSION_CAP,
  topicMastery, readiness, streakFrom,
  encodeBackup, decodeBackup,
} from '../scheduler.js';

// A deck of n cards, all one priority. Ids are stable across calls so backup
// round-trip tests can rebuild an equivalent deck.
const deck = (n, priority = 1, prefix = 'c') =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, topic: 't', priority }));

// ---------------------------------------------------------------- date keys

test('toDateKey formats a local date as YYYY-MM-DD', () => {
  assert.equal(toDateKey(new Date(2026, 6, 28)), '2026-07-28');
  assert.equal(toDateKey(new Date(2026, 0, 5)), '2026-01-05');
});

test('parseDateKey round-trips through toDateKey', () => {
  assert.equal(toDateKey(parseDateKey('2026-08-22')), '2026-08-22');
});

test('addDays crosses month and year boundaries', () => {
  assert.equal(addDays('2026-07-28', 5), '2026-08-02');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(addDays('2026-08-01', -1), '2026-07-31');
});

test('daysBetween counts whole days and survives a DST shift', () => {
  assert.equal(daysBetween('2026-07-28', '2026-08-22'), 25);
  assert.equal(daysBetween('2026-08-22', '2026-07-28'), -25);
  assert.equal(daysBetween('2026-07-28', '2026-07-28'), 0);
  // US DST ends 2026-11-01, so this span contains a 25-hour day. Truncating
  // instead of rounding would report 3.
  assert.equal(daysBetween('2026-10-30', '2026-11-03'), 4);
});

// ------------------------------------------------------------ box transitions

test('intervalForBox returns the doubling schedule', () => {
  assert.deepEqual(BOX_INTERVALS, [1, 2, 4, 8, 16]);
  assert.equal(intervalForBox(1), 1);
  assert.equal(intervalForBox(3), 4);
  assert.equal(intervalForBox(5), 16);
});

test('a correct answer promotes one box and schedules by the new box', () => {
  assert.deepEqual(answerCard(undefined, true, '2026-07-28'), { box: 2, due: '2026-07-30' });
  assert.deepEqual(answerCard({ box: 2, due: '2026-07-28' }, true, '2026-07-28'), { box: 3, due: '2026-08-01' });
  assert.deepEqual(answerCard({ box: 4, due: '2026-07-28' }, true, '2026-07-28'), { box: 5, due: '2026-08-13' });
});

test('box 5 is the ceiling', () => {
  assert.deepEqual(answerCard({ box: MAX_BOX, due: '2026-07-28' }, true, '2026-07-28'), { box: 5, due: '2026-08-13' });
});

test('a wrong answer resets to box 1, due tomorrow, from any box', () => {
  assert.deepEqual(answerCard({ box: 5, due: '2026-07-28' }, false, '2026-07-28'), { box: 1, due: '2026-07-29' });
  assert.deepEqual(answerCard(undefined, false, '2026-07-28'), { box: 1, due: '2026-07-29' });
});

test('the spec trajectory holds for an always-correct card', () => {
  // Spec section 8 claims exposures at t, t+2, t+6, t+14, t+30.
  let state;
  let day = '2026-07-28';
  const seen = [day];
  for (let i = 0; i < 4; i++) {
    state = answerCard(state, true, day);
    day = state.due;
    seen.push(day);
  }
  assert.deepEqual(seen, ['2026-07-28', '2026-07-30', '2026-08-03', '2026-08-11', '2026-08-27']);
  assert.deepEqual(seen.map(d => daysBetween('2026-07-28', d)), [0, 2, 6, 14, 30]);
});

// ------------------------------------------------------------- new-per-day

test('newPerDay divides the unseen core across days minus the review buffer', () => {
  // 300 unseen core cards, 25 days out, 7-day buffer => 18 days => ceil(300/18) = 17
  assert.equal(newPerDay({ cards: deck(300), states: {}, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 17);
});

test('newPerDay is clamped to [5, 30]', () => {
  assert.equal(newPerDay({ cards: deck(10), states: {}, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 5);
  assert.equal(newPerDay({ cards: deck(2000), states: {}, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 30);
});

test('newPerDay ignores priority 3 until the core is exhausted', () => {
  const cards = [...deck(18, 1, 'core'), ...deck(180, 3, 'stretch')];
  // Core only: ceil(18/18) = 1, clamped up to the floor of 5.
  assert.equal(newPerDay({ cards, states: {}, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 5);
  // Core seen => stretch becomes the scope: ceil(180/18) = 10.
  const states = Object.fromEntries(
    cards.filter(card => card.priority === 1).map(card => [card.id, { box: 2, due: '2026-08-01' }]),
  );
  assert.equal(newPerDay({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 10);
});

test('newPerDay is 0 when every card has been introduced', () => {
  const cards = deck(10);
  const states = Object.fromEntries(cards.map(card => [card.id, { box: 3, due: '2026-08-05' }]));
  assert.equal(newPerDay({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }), 0);
});

test('newPerDay survives a past event date without demanding the whole deck', () => {
  assert.equal(newPerDay({ cards: deck(300), states: {}, todayKey: '2026-09-01', eventDateKey: '2026-08-22' }), 30);
});

// ------------------------------------------------------------- session queue

test('buildSession puts due cards first, lowest box first, then new cards', () => {
  const cards = [
    { id: 'high', topic: 't', priority: 1 },
    { id: 'low', topic: 't', priority: 1 },
    { id: 'fresh', topic: 't', priority: 1 },
  ];
  const states = {
    high: { box: 4, due: '2026-07-28' },
    low: { box: 1, due: '2026-07-27' },
  };
  assert.deepEqual(
    buildSession({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }),
    ['low', 'high', 'fresh'],
  );
});

test('buildSession excludes cards not yet due', () => {
  const cards = deck(2);
  const states = { c0: { box: 2, due: '2026-08-05' }, c1: { box: 1, due: '2026-07-28' } };
  assert.deepEqual(
    buildSession({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }),
    ['c1'],
  );
});

test('buildSession respects the session cap', () => {
  const cards = deck(500);
  const states = Object.fromEntries(cards.map(card => [card.id, { box: 1, due: '2026-07-01' }]));
  assert.equal(
    buildSession({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }).length,
    SESSION_CAP,
  );
});

test('buildSession introduces the core in priority order and holds back stretch cards', () => {
  const cards = [
    { id: 'p3', topic: 't', priority: 3 },
    { id: 'p1', topic: 't', priority: 1 },
    { id: 'p2', topic: 't', priority: 2 },
  ];
  // Priority 3 is deliberately absent: it is authored and searchable from day
  // one but must not enter the review rotation while core cards remain unseen.
  assert.deepEqual(
    buildSession({ cards, states: {}, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }),
    ['p1', 'p2'],
  );

  // Once the core is seen and not yet due again, the stretch card is pulled in.
  const states = {
    p1: { box: 2, due: '2026-08-05' },
    p2: { box: 2, due: '2026-08-05' },
  };
  assert.deepEqual(
    buildSession({ cards, states, todayKey: '2026-07-28', eventDateKey: '2026-08-22' }),
    ['p3'],
  );
});

// Simulate the real thing so the spec's load table is asserted rather than
// asserted-about. Deterministic miss pattern (every fourth answer wrong) stands
// in for a ~75% hit rate without needing randomness.
function simulateLoad(total, days = 25, eventDateKey = '2026-08-22') {
  const cards = deck(total);
  const states = {};
  let day = '2026-07-28';
  let seen = 0;
  let answers = 0;
  for (let i = 0; i < days; i++) {
    const session = buildSession({ cards, states, todayKey: day, eventDateKey });
    seen += session.length;
    for (const id of session) {
      states[id] = answerCard(states[id], ++answers % 4 !== 0, day);
    }
    day = addDays(day, 1);
  }
  return {
    perDay: Math.round(seen / days),
    introduced: Object.keys(states).length,
    unintroduced: total - Object.keys(states).length,
  };
}

test('the spec load table reproduces from the interval schedule', () => {
  const release1 = simulateLoad(150);
  const core = simulateLoad(300);
  const whole = simulateLoad(440);
  const minutes = result => Math.round((result.perDay * 12) / 60);
  console.log('\n    measured over 25 days to 2026-08-22 (12s/card, every 4th answer wrong):');
  for (const [label, result] of [['150 (release 1)', release1], ['300 (full core)', core], ['440 (whole deck)', whole]]) {
    console.log(`      ${label.padEnd(17)} ${String(result.perDay).padStart(3)} cards/day  ~${minutes(result)} min  `
      + `${result.introduced} introduced, ${result.unintroduced} never seen`);
  }
  console.log('');

  // Release 1 is the shape that actually works: the entire deck enters rotation,
  // inside the agreed budget.
  assert.equal(release1.unintroduced, 0, 'release 1 must introduce every card before the event');
  assert.ok(minutes(release1) <= 15, `release 1 averaged ${release1.perDay}/day, over the 15-minute budget`);

  // The real failure mode of an oversized deck is NOT longer sessions. The
  // session cap holds daily time roughly flat and starves coverage instead, so
  // cards silently never enter rotation. That is worse, because it is invisible:
  // the app would look like it was keeping up.
  assert.ok(
    whole.unintroduced > 100,
    `expected an oversized deck to strand cards, but only ${whole.unintroduced} went unintroduced`,
  );
  assert.ok(
    whole.unintroduced > core.unintroduced && core.unintroduced > release1.unintroduced,
    'stranded-card count must grow with deck size',
  );
  assert.ok(
    minutes(whole) - minutes(release1) < 10,
    'daily time should stay bounded by the session cap even as the deck grows',
  );
});

// --------------------------------------------------------- mastery + streak

test('topicMastery treats unseen cards as box 1, so mastery starts at zero', () => {
  const cards = [
    { id: 'a', topic: 'arcs', priority: 1 },
    { id: 'b', topic: 'arcs', priority: 1 },
  ];
  assert.deepEqual(topicMastery({ cards, states: {} }), { arcs: 0 });
  assert.deepEqual(topicMastery({ cards, states: { a: { box: 5, due: 'x' }, b: { box: 5, due: 'x' } } }), { arcs: 100 });
  assert.deepEqual(topicMastery({ cards, states: { a: { box: 3, due: 'x' } } }), { arcs: 25 });
});

test('readiness weights priority 1 highest', () => {
  const cards = [
    { id: 'must', topic: 't', priority: 1 },
    { id: 'nice', topic: 't', priority: 3 },
  ];
  const mustKnown = readiness({ cards, states: { must: { box: 5, due: 'x' } } });
  const niceKnown = readiness({ cards, states: { nice: { box: 5, due: 'x' } } });
  assert.ok(mustKnown > niceKnown, `must-know (${mustKnown}) should outweigh nice-to-know (${niceKnown})`);
  assert.equal(readiness({ cards, states: {} }), 0);
  assert.equal(readiness({ cards, states: { must: { box: 5, due: 'x' }, nice: { box: 5, due: 'x' } } }), 100);
});

test('streakFrom counts consecutive days and tolerates today being unanswered', () => {
  assert.equal(streakFrom(['2026-07-26', '2026-07-27', '2026-07-28'], '2026-07-28'), 3);
  // Today not answered yet: yesterday's streak stands until midnight.
  assert.equal(streakFrom(['2026-07-26', '2026-07-27'], '2026-07-28'), 2);
  assert.equal(streakFrom(['2026-07-24', '2026-07-27'], '2026-07-28'), 1);
  assert.equal(streakFrom([], '2026-07-28'), 0);
  assert.equal(streakFrom(['2026-07-20'], '2026-07-28'), 0);
});

// ---------------------------------------------------------------- backup codec

test('encodeBackup produces a header and two characters per card', () => {
  const cards = deck(5);
  const code = encodeBackup({ cards, states: {}, deckVersion: 1, baseDateKey: '2026-07-28' });
  assert.match(code, /^OP1\|1\|2026-07-28\|/);
  assert.equal(code.split('|')[3].length, cards.length * 2);
});

test('backup round-trips box and due date', () => {
  const cards = deck(5);
  const states = {
    c0: { box: 3, due: '2026-08-01' },
    c2: { box: 5, due: '2026-08-22' },
  };
  const restored = decodeBackup(
    encodeBackup({ cards, states, deckVersion: 1, baseDateKey: '2026-07-28' }),
    { cards },
  );
  assert.deepEqual(restored.states, states);
  assert.equal(restored.baseDateKey, '2026-07-28');
  assert.equal(restored.uncoveredCount, 0);
});

test('an overdue card restores as due on the backup date, not before it', () => {
  const cards = deck(5);
  const code = encodeBackup({ cards, states: { c0: { box: 2, due: '2026-07-01' } }, deckVersion: 1, baseDateKey: '2026-07-28' });
  assert.deepEqual(decodeBackup(code, { cards }).states, { c0: { box: 2, due: '2026-07-28' } });
});

test('a due date beyond the 35-day window clamps rather than corrupting', () => {
  const cards = deck(5);
  const code = encodeBackup({ cards, states: { c0: { box: 5, due: '2027-01-01' } }, deckVersion: 1, baseDateKey: '2026-07-28' });
  assert.deepEqual(decodeBackup(code, { cards }).states, { c0: { box: 5, due: addDays('2026-07-28', 35) } });
});

test('a short payload restores as a prefix and reports what it did not cover', () => {
  const code = encodeBackup({ cards: deck(2), states: { c0: { box: 4, due: '2026-08-02' } }, deckVersion: 1, baseDateKey: '2026-07-28' });
  const restored = decodeBackup(code, { cards: deck(5) });
  assert.deepEqual(restored.states, { c0: { box: 4, due: '2026-08-02' } });
  assert.equal(restored.coveredCount, 2);
  assert.equal(restored.uncoveredCount, 3);
});

test('decodeBackup rejects malformed codes without applying anything', () => {
  const cards = deck(5);
  const cases = [
    ['', /empty/i],
    ['nonsense', /not a Log Pose backup/i],
    ['OP1|1|2026-07-28', /malformed/i],
    ['OP1|1|not-a-date|11', /date/i],
    ['OP1|1|2026-02-30|11', /date/i],
    ['OP1|1|2026-07-28|111', /even/i],
    [`OP1|1|2026-07-28|${'11'.repeat(99)}`, /longer than/i],
    ['OP1|1|2026-07-28|91', /box/i],
    ['OP1|1|2026-07-28|1!', /character/i],
  ];
  for (const [code, pattern] of cases) {
    assert.throws(() => decodeBackup(code, { cards }), pattern, `expected rejection for ${JSON.stringify(code)}`);
  }
});
