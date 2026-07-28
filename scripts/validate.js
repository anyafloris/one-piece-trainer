// Deck integrity gate. Run before every deck commit and before publishing:
//   node scripts/validate.js
//
// Two tiers on purpose. Fatal findings exit 1 and block the commit: they are
// structural, objective, and always real bugs. Warnings print and exit 0: they
// come from heuristics that cannot be perfectly accurate, and a linter that
// blocks on a guess teaches authors to write around it rather than fix things.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const TOPICS = new Set([
  'straw-hats', 'characters', 'arcs', 'plotlines', 'devil-fruits',
  'places', 'items-ships', 'oda', 'franchise',
]);
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Digits, ordinals, or explicit chapter/volume references: anything that reads
// as a checkable factual claim rather than prose.
const NUMERIC_CLAIM = /\b(\d{2,}|\d+(st|nd|rd|th)|chapter \d+|volume \d+)\b/i;
const EM_DASH = '—';
const LABEL_MAX = 40;

const fatal = [];
const warn = [];

let deck;
try {
  deck = JSON.parse(readFileSync(join(root, 'data/cards.json'), 'utf8'));
} catch (error) {
  console.error(`x could not read data/cards.json: ${error.message}`);
  process.exit(1);
}

const cards = Array.isArray(deck.cards) ? deck.cards : [];
if (!Number.isInteger(deck.deckVersion)) fatal.push('deckVersion must be an integer');
if (cards.length === 0) fatal.push('cards must be a non-empty array');

const seen = new Map();

for (const [index, card] of cards.entries()) {
  const where = `card ${index + 1} (${card.id ?? 'no id'})`;

  if (!card.id || !ID_PATTERN.test(card.id)) {
    fatal.push(`${where}: id must be lowercase kebab-case ASCII (letters, digits, hyphens)`);
  }
  if (seen.has(card.id)) {
    fatal.push(`${where}: duplicate id, first seen at card ${seen.get(card.id) + 1}`);
  }
  seen.set(card.id, index);

  if (!TOPICS.has(card.topic)) fatal.push(`${where}: unknown topic "${card.topic}"`);
  if (![1, 2, 3].includes(card.priority)) fatal.push(`${where}: priority must be 1, 2, or 3`);

  for (const field of ['front', 'back']) {
    if (typeof card[field] !== 'string' || card[field].trim() === '') {
      fatal.push(`${where}: ${field} must be a non-empty string`);
    } else if (card[field].includes(EM_DASH)) {
      fatal.push(`${where}: ${field} contains an em-dash, which house style bans`);
    }
  }

  if (card.tags !== undefined && !Array.isArray(card.tags)) {
    fatal.push(`${where}: tags must be an array when present`);
  }
  if (card.source !== undefined && !/^https:\/\//.test(card.source)) {
    fatal.push(`${where}: source must be an https URL`);
  }

  // --- pictures ---
  if (card.image !== undefined) {
    if (card.imageSide !== undefined && !['front', 'back'].includes(card.imageSide)) {
      fatal.push(`${where}: imageSide must be "front" or "back"`);
    }
    if (card.imageWiki === undefined && !existsSync(join(root, card.image))) {
      fatal.push(`${where}: image file is missing and no imageWiki is set to fetch it from: ${card.image}`);
    }
  } else {
    if (card.imageSide !== undefined) fatal.push(`${where}: imageSide set but no image`);
    if (card.imageWiki !== undefined) fatal.push(`${where}: imageWiki set but no image path to write to`);
  }
  if (card.imageWiki !== undefined && (typeof card.imageWiki !== 'string' || card.imageWiki.trim() === '')) {
    fatal.push(`${where}: imageWiki must be a non-empty wiki page title`);
  }

  // A picture-front card without a short label cannot become a recognition
  // question and would silently vanish from quiz mode. Catch it here instead.
  if (card.imageSide === 'front' && (typeof card.label !== 'string' || card.label.trim() === '')) {
    fatal.push(`${where}: imageSide "front" requires a short label to use as the answer option`);
  }
  if (typeof card.label === 'string' && card.label.length > LABEL_MAX) {
    warn.push(`${where}: label is ${card.label.length} characters, which will crowd a phone-sized option row`);
  }

  // --- authored quiz blocks ---
  if (card.quiz !== undefined) {
    const { question, distractors } = card.quiz;
    if (typeof question !== 'string' || question.trim() === '') {
      fatal.push(`${where}: quiz.question must be a non-empty string`);
    }
    if (!Array.isArray(distractors) || distractors.length !== 3) {
      fatal.push(`${where}: quiz.distractors must hold exactly 3 entries`);
    } else {
      if (new Set(distractors).size !== 3) fatal.push(`${where}: quiz.distractors contains duplicates`);
      if (distractors.some(entry => entry === card.back)) {
        fatal.push(`${where}: a distractor is identical to the correct answer`);
      }
      if (distractors.some(entry => typeof entry !== 'string' || entry.trim() === '')) {
        fatal.push(`${where}: quiz.distractors entries must be non-empty strings`);
      }
    }
  }

  // --- warning tier ---
  if (!card.source && (NUMERIC_CLAIM.test(card.front ?? '') || NUMERIC_CLAIM.test(card.back ?? ''))) {
    warn.push(`${where}: makes a numeric or dated claim but carries no source URL`);
  }
}

// Append-only order guard. Existing ids must keep their positions forever,
// because the backup codec is positional: reordering would silently map a
// restored box onto the wrong card.
const lockPath = join(root, 'data/order.lock');
if (!existsSync(lockPath)) {
  fatal.push('data/order.lock is missing');
} else {
  const locked = readFileSync(lockPath, 'utf8').split('\n').map(line => line.trim()).filter(Boolean);
  if (locked.length > cards.length) {
    fatal.push(
      `order.lock lists ${locked.length} ids but the deck has ${cards.length}: `
      + 'cards were removed, which invalidates every existing backup code',
    );
  }
  let mismatch = false;
  for (const [index, id] of locked.entries()) {
    if (cards[index]?.id !== id) {
      fatal.push(
        `order.lock mismatch at position ${index + 1}: expected "${id}", found `
        + `"${cards[index]?.id ?? '(nothing)'}". Cards are append-only: never insert or reorder.`,
      );
      mismatch = true;
      break;
    }
  }
  // Save the author the double bookkeeping: if the lock is a correct prefix,
  // print exactly what to append rather than making them retype it.
  if (!mismatch && locked.length < cards.length) {
    const missing = cards.slice(locked.length).map(card => card.id);
    warn.push(`order.lock is ${missing.length} id(s) short. Append these lines, in this order:`);
    for (const id of missing) warn.push(`    ${id}`);
  }
}

// --- report ---
const byTopic = {};
for (const card of cards) byTopic[card.topic] = (byTopic[card.topic] ?? 0) + 1;
const core = cards.filter(card => card.priority <= 2).length;

console.log(`Deck: ${cards.length} cards (${core} scheduled core, ${cards.length - core} stretch)`);
console.log('By topic: ' + Object.entries(byTopic).map(([topic, n]) => `${topic} ${n}`).join(', '));
console.log(
  `Quiz blocks: ${cards.filter(card => card.quiz).length}, `
  + `pictures: ${cards.filter(card => card.image).length}, `
  + `sourced: ${cards.filter(card => card.source).length}/${cards.length}`,
);

if (warn.length) {
  console.log(`\n${warn.length} warning(s):`);
  for (const message of warn) console.log(message.startsWith('    ') ? message : `  ! ${message}`);
}
if (fatal.length) {
  console.error(`\n${fatal.length} fatal error(s):`);
  for (const message of fatal) console.error(`  x ${message}`);
  process.exit(1);
}
console.log('\nDeck OK.');
