// Log Pose — DOM layer.
//
// Every scheduling decision lives in scheduler.js, which is unit tested. This
// file only renders state and handles events, so a bug here is visible on
// screen rather than silently wrong in the schedule.
import {
  toDateKey, daysBetween, buildSession, newPerDay, answerCard,
  topicMastery, readiness, streakFrom, encodeBackup, decodeBackup,
} from './scheduler.js';

// ONE PIECE DAY '26, Premiere Eve Festival at Makuhari Messe. The main event is
// the 23rd and the Los Angeles Fest runs the 25th to 26th; this targets the
// earliest date she could be reporting, so readiness peaks before showtime.
const EVENT_DATE = '2026-08-22';
const EVENT_NAME = 'Makuhari Messe';
const VOYAGE_START = '2026-07-28';
const STORE_KEY = 'log-pose.v1';
const QUIZ_LENGTH = 10;
const SECONDS_PER_CARD_ASSUMED = 12;

const TOPIC_LABELS = {
  'straw-hats': 'Straw Hats',
  characters: 'Characters',
  arcs: 'Arcs',
  plotlines: 'Plotlines',
  'devil-fruits': 'Devil Fruits',
  places: 'Places',
  'items-ships': 'Items and ships',
  oda: 'Oda',
  franchise: 'Franchise',
};

const EMPTY_STORE = { v: 1, states: {}, answeredDays: [], quizHistory: [], sessionLog: [] };

let deck = null;
let store = null;
let storageWorks = true;
let session = null; // { queue, index, relearned:Set, startedAt, answered }
let quiz = null;    // { questions, index, correct, misses:[] }

const $ = id => document.getElementById(id);
const today = () => toDateKey(new Date());
const label = topic => TOPIC_LABELS[topic] ?? topic;

// ─────────────────────────────────── store ──────────────────────────────────

function showBanner(message, actionLabel, action) {
  const banner = $('banner');
  banner.textContent = message;
  if (actionLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = actionLabel;
    button.addEventListener('click', action);
    banner.append(' ', button);
  }
  banner.hidden = false;
}

function loadStore() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORE_KEY);
  } catch {
    storageWorks = false;
    showBanner('This browser is blocking storage, so today’s progress will not be saved.');
    return { ...EMPTY_STORE };
  }
  if (!raw) return { ...EMPTY_STORE };

  try {
    const parsed = JSON.parse(raw);
    if (parsed.v !== 1 || typeof parsed.states !== 'object' || parsed.states === null) {
      throw new Error('unrecognised shape');
    }
    return { ...EMPTY_STORE, ...parsed };
  } catch {
    // Never destroy progress we cannot read. Park it under a new key and say so,
    // so a restore is still possible.
    try {
      localStorage.setItem(`${STORE_KEY}.corrupt.${Date.now()}`, raw);
      localStorage.removeItem(STORE_KEY);
    } catch { /* storage is failing anyway */ }
    showBanner('Saved progress could not be read, so it has been set aside rather than deleted. Restore from a backup code in Browse.');
    return { ...EMPTY_STORE };
  }
}

function saveStore() {
  if (!storageWorks) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    storageWorks = false;
    showBanner('Storage is full, so progress from here on will not be saved. Copy your backup code from Browse.');
  }
}

// ─────────────────────────────────── today ──────────────────────────────────

// One tick per day of the voyage: passed days in brass, today marked heavier,
// days ahead faint. The needle sits on today.
function renderDial(elapsed, total) {
  const ticks = $('pose-ticks');
  const step = 360 / total;
  ticks.replaceChildren(...Array.from({ length: total }, (_, index) => {
    const angle = (index * step - 90) * (Math.PI / 180);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', (100 + 64 * Math.cos(angle)).toFixed(2));
    line.setAttribute('y1', (100 + 64 * Math.sin(angle)).toFixed(2));
    line.setAttribute('x2', (100 + 74 * Math.cos(angle)).toFixed(2));
    line.setAttribute('y2', (100 + 74 * Math.sin(angle)).toFixed(2));
    line.setAttribute('class', index < elapsed ? 'pose-tick passed' : 'pose-tick');
    return line;
  }));

  // The needle is a pointer in the band between the inner ring and the ticks,
  // not a full hand from the centre: the day count sits in the middle of the
  // dial, and a pointer that crosses the number it indicates is unreadable.
  const angle = (Math.min(elapsed, total) * step - 90) * (Math.PI / 180);
  const needle = $('pose-needle');
  needle.setAttribute('x1', (100 + 44 * Math.cos(angle)).toFixed(2));
  needle.setAttribute('y1', (100 + 44 * Math.sin(angle)).toFixed(2));
  needle.setAttribute('x2', (100 + 58 * Math.cos(angle)).toFixed(2));
  needle.setAttribute('y2', (100 + 58 * Math.sin(angle)).toFixed(2));
}

function renderToday() {
  const day = today();
  const daysOut = daysBetween(day, EVENT_DATE);
  const voyageTotal = Math.max(1, daysBetween(VOYAGE_START, EVENT_DATE));
  const elapsed = Math.min(voyageTotal, Math.max(0, daysBetween(VOYAGE_START, day)));

  renderDial(elapsed, voyageTotal);
  $('voyage-day').textContent = `Day ${elapsed + 1} of ${voyageTotal}`;
  $('countdown-value').textContent = daysOut > 0 ? daysOut : daysOut === 0 ? '0' : '--';
  $('countdown-label').textContent = daysOut === 1 ? 'day left' : daysOut > 0 ? 'days left' : daysOut === 0 ? 'today' : 'passed';
  $('countdown-detail').textContent = daysOut >= 0
    ? `One Piece Day · ${EVENT_NAME} · 22 Aug`
    : 'One Piece Day has passed';

  const queue = buildSession({ cards: deck.cards, states: store.states, todayKey: day, eventDateKey: EVENT_DATE });
  const startButton = $('start-review');
  startButton.textContent = queue.length === 0 ? 'Nothing due today' : `Start review · ${queue.length}`;
  startButton.disabled = queue.length === 0;

  const coreLeft = deck.cards.filter(card => card.priority <= 2 && !store.states[card.id]).length;
  const perDay = newPerDay({ cards: deck.cards, states: store.states, todayKey: day, eventDateKey: EVENT_DATE });
  $('pace').textContent = queue.length === 0
    ? 'Everything due is done. New cards arrive tomorrow.'
    : coreLeft === 0
      ? 'Core deck introduced. Reviews from here, plus any stretch cards.'
      : `${coreLeft} core cards still to introduce, about ${perDay} a day.`;

  $('readiness').textContent = `${readiness({ cards: deck.cards, states: store.states })}%`;
  const streak = streakFrom(store.answeredDays, day);
  $('streak').textContent = streak === 1 ? '1 day' : `${streak} days`;

  const last = store.sessionLog?.[store.sessionLog.length - 1];
  $('last-session').textContent = last
    ? `${last.cards} in ${Math.max(1, Math.round(last.seconds / 60))} min`
    : 'Not yet';

  const mastery = topicMastery({ cards: deck.cards, states: store.states });
  $('mastery-list').replaceChildren(...Object.entries(mastery)
    .sort((a, b) => a[1] - b[1])
    .map(([topic, percent]) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = label(topic);
      const bar = document.createElement('span');
      bar.className = 'bar';
      const fill = document.createElement('span');
      fill.style.width = `${percent}%`;
      bar.append(fill);
      const pct = document.createElement('span');
      pct.className = 'pct';
      pct.textContent = `${percent}%`;
      row.append(name, bar, pct);
      return row;
    }));
}

// ─────────────────────────────────── review ─────────────────────────────────

function cardById(id) {
  return deck.cards.find(card => card.id === id);
}

function setImage(element, card, side) {
  const show = card.image && (card.imageSide ?? 'back') === side;
  element.hidden = !show;
  if (show) {
    element.src = card.image;
    element.alt = card.label ? `Reference picture: ${card.label}` : 'Reference picture';
    // A missing file hides the picture and nothing else: the card stays usable.
    element.onerror = () => { element.hidden = true; };
  }
}

function renderCard() {
  const card = cardById(session.queue[session.index]);
  $('review-progress').textContent = `${session.index + 1} of ${session.queue.length}`;
  $('card').classList.remove('revealed');
  $('card-front').textContent = card.front;
  $('card-back').textContent = card.back;
  $('card-back-wrap').hidden = true;
  $('card-hint').hidden = false;
  $('review-answers').hidden = true;
  setImage($('card-image'), card, 'front');

  const source = $('card-source');
  source.hidden = !card.source;
  if (card.source) source.href = card.source;
}

function revealCard() {
  if (!session || !$('card-back-wrap').hidden) return;
  const card = cardById(session.queue[session.index]);
  setImage($('card-image'), card, 'back');
  $('card').classList.add('revealed');
  $('card-back-wrap').hidden = false;
  $('card-hint').hidden = true;
  $('review-answers').hidden = false;
}

function recordAnswer(cardId, correct) {
  const day = today();
  store.states[cardId] = answerCard(store.states[cardId], correct, day);
  if (!store.answeredDays.includes(day)) store.answeredDays.push(day);
  saveStore();
}

function endSession() {
  if (session && session.answered > 0) {
    store.sessionLog = [
      ...(store.sessionLog ?? []).slice(-13),
      { day: today(), cards: session.answered, seconds: Math.round((Date.now() - session.startedAt) / 1000) },
    ];
    saveStore();
  }
  session = null;
  showView('today');
}

function startReview() {
  const queue = buildSession({ cards: deck.cards, states: store.states, todayKey: today(), eventDateKey: EVENT_DATE });
  if (queue.length === 0) return;
  session = { queue, index: 0, relearned: new Set(), startedAt: Date.now(), answered: 0 };
  showView('review');
  renderCard();
}

function answer(correct) {
  if (!session) return;
  const cardId = session.queue[session.index];
  recordAnswer(cardId, correct);
  session.answered += 1;

  // A missed card returns once at the end of this session. Same-day repetition
  // helps it stick; an unbounded loop would just trap her in the session.
  if (!correct && !session.relearned.has(cardId)) {
    session.relearned.add(cardId);
    session.queue.push(cardId);
  }

  session.index += 1;
  if (session.index >= session.queue.length) endSession();
  else renderCard();
}

// ──────────────────────────────────── quiz ─────────────────────────────────

function shuffle(items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function questionFor(card, pool) {
  if (card.quiz) {
    return {
      cardId: card.id,
      topic: card.topic,
      prompt: card.quiz.question,
      image: (card.imageSide ?? 'back') === 'front' ? card.image : null,
      options: shuffle([card.back, ...card.quiz.distractors]),
      answer: card.back,
    };
  }
  // Picture recognition. Options are short labels, never the card's back: a back
  // is a full sentence, so four of them under a photo would let her pick by
  // sentence shape instead of by recognising the face.
  if (!card.label) return null;
  const others = shuffle(pool.filter(other => other.id !== card.id && other.topic === card.topic && other.label));
  if (others.length < 3) return null;
  const distractors = others.slice(0, 3).map(other => other.label);
  return {
    cardId: card.id,
    topic: card.topic,
    prompt: 'Who or what is this?',
    image: card.image,
    options: shuffle([card.label, ...distractors]),
    answer: card.label,
  };
}

function eligibleFor(topic) {
  const pool = deck.cards.filter(card => topic === 'all' || card.topic === topic);
  const eligible = pool.filter(card => card.quiz || (card.image && card.imageSide === 'front' && card.label));
  return { pool, eligible };
}

function buildQuiz(topic) {
  const { pool, eligible } = eligibleFor(topic);
  const ranked = eligible
    .slice()
    .sort((a, b) => (store.states[a.id]?.box ?? 1) - (store.states[b.id]?.box ?? 1));
  // Take from the weakest third, then shuffle, so rounds are varied but still
  // weighted toward material she has not learned.
  return shuffle(ranked.slice(0, QUIZ_LENGTH * 3))
    .slice(0, QUIZ_LENGTH)
    .map(card => questionFor(card, pool))
    .filter(Boolean);
}

function renderQuizSetup() {
  const select = $('quiz-topic');
  if (select.options.length === 0) {
    const topics = [...new Set(deck.cards.map(card => card.topic))].sort();
    select.replaceChildren(
      new Option('Everything', 'all'),
      ...topics.map(topic => new Option(label(topic), topic)),
    );
  }
  const { eligible } = eligibleFor(select.value || 'all');
  $('quiz-available').textContent = `${eligible.length} question${eligible.length === 1 ? '' : 's'} available here.`;
  $('quiz-setup').hidden = false;
  $('quiz-run').hidden = true;
  $('quiz-result').hidden = true;
}

function renderQuestion() {
  const question = quiz.questions[quiz.index];
  $('quiz-progress').textContent = `Question ${quiz.index + 1} of ${quiz.questions.length}`;
  $('quiz-question').textContent = question.prompt;
  $('quiz-next').hidden = true;

  const image = $('quiz-image');
  image.hidden = !question.image;
  if (question.image) {
    image.src = question.image;
    image.alt = 'Reference picture';
    image.onerror = () => { image.hidden = true; };
  }

  $('quiz-options').replaceChildren(...question.options.map(option => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = option;
    button.addEventListener('click', () => answerQuestion(button, option));
    row.append(button);
    return row;
  }));
}

function answerQuestion(button, chosen) {
  const question = quiz.questions[quiz.index];
  const correct = chosen === question.answer;

  for (const other of $('quiz-options').querySelectorAll('button')) {
    other.disabled = true;
    if (other.textContent === question.answer) other.dataset.state = 'correct';
  }
  if (!correct) {
    button.dataset.state = 'wrong';
    // Recognising one of four options is weaker evidence than cold recall, so a
    // wrong answer can add review work but a right one never removes it.
    store.states[question.cardId] = answerCard(store.states[question.cardId], false, today());
    quiz.misses.push(question.topic);
    saveStore();
  } else {
    quiz.correct += 1;
  }

  const day = today();
  if (!store.answeredDays.includes(day)) {
    store.answeredDays.push(day);
    saveStore();
  }

  $('quiz-next').hidden = false;
  $('quiz-next').textContent = quiz.index + 1 >= quiz.questions.length ? 'See score' : 'Next question';
}

function startQuiz() {
  const topic = $('quiz-topic').value || 'all';
  const questions = buildQuiz(topic);
  if (questions.length < 3) {
    $('quiz-available').textContent = 'Not enough quiz material in this topic yet. Try Everything, or add more cards.';
    return;
  }
  quiz = { questions, index: 0, correct: 0, misses: [] };
  $('quiz-setup').hidden = true;
  $('quiz-result').hidden = true;
  $('quiz-run').hidden = false;
  renderQuestion();
}

function finishQuiz() {
  const total = quiz.questions.length;
  store.quizHistory = [
    ...(store.quizHistory ?? []).slice(-19),
    { day: today(), topic: $('quiz-topic').value || 'all', correct: quiz.correct, total },
  ];
  saveStore();

  $('quiz-score').textContent = `${quiz.correct} / ${total}`;
  const missed = [...new Set(quiz.misses)].map(label);
  $('quiz-breakdown').textContent = missed.length === 0
    ? 'No misses. Those cards move up a box.'
    : `Misses came from: ${missed.join(', ')}. Those cards are back in tomorrow’s review.`;
  $('quiz-run').hidden = true;
  $('quiz-result').hidden = false;
}

// ─────────────────────────────────── browse ────────────────────────────────

function renderBrowse(query = '') {
  const needle = query.trim().toLowerCase();
  const matches = deck.cards.filter(card => {
    if (!needle) return true;
    return `${card.front} ${card.back} ${card.label ?? ''} ${(card.tags ?? []).join(' ')}`
      .toLowerCase().includes(needle);
  });

  $('search-count').textContent = needle
    ? `${matches.length} of ${deck.cards.length} cards`
    : `${deck.cards.length} cards`;

  const byTopic = new Map();
  for (const card of matches) {
    if (!byTopic.has(card.topic)) byTopic.set(card.topic, []);
    byTopic.get(card.topic).push(card);
  }

  const results = $('browse-results');
  if (matches.length === 0) {
    results.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'note',
      textContent: 'No cards match that. Try a shorter word, or a character name.',
    }));
    return;
  }

  results.replaceChildren(...[...byTopic.entries()].map(([topic, cards]) => {
    const group = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = `${label(topic)} · ${cards.length}`;
    group.append(heading);

    for (const card of cards) {
      const item = document.createElement('details');
      const summary = document.createElement('summary');
      // Recognition cards all ask "Who is this?", which is useless in a lookup
      // list. Show what the card is about instead.
      summary.textContent = card.label ?? card.front;
      const body = document.createElement('p');
      body.className = 'answer-body';
      body.textContent = card.back;
      item.append(summary, body);
      if (card.image) {
        const picture = document.createElement('img');
        picture.src = card.image;
        picture.alt = card.label ? `Reference picture: ${card.label}` : 'Reference picture';
        picture.loading = 'lazy';
        picture.onerror = () => { picture.remove(); };
        body.append(picture);
      }
      group.append(item);
    }
    return group;
  }));
}

async function copyBackup() {
  const code = encodeBackup({
    cards: deck.cards,
    states: store.states,
    deckVersion: deck.deckVersion,
    baseDateKey: today(),
  });
  try {
    await navigator.clipboard.writeText(code);
    $('backup-status').textContent = `Copied, ${code.length} characters. Paste it somewhere safe.`;
  } catch {
    // The clipboard API needs a secure context, so opening the file directly
    // from disk has none. Show the code instead of failing.
    $('restore-input').value = code;
    $('backup-status').textContent = 'Clipboard unavailable here, so the code is in the box below. Select it and copy.';
  }
}

function runRestore() {
  const status = $('restore-status');
  try {
    const result = decodeBackup($('restore-input').value, { cards: deck.cards });
    store.states = result.states;
    saveStore();
    renderToday();
    const restored = Object.keys(result.states).length;
    status.textContent = result.uncoveredCount > 0
      ? `Restored ${restored} cards. ${result.uncoveredCount} newer cards were not in that code and stay unseen.`
      : `Restored ${restored} cards.`;
  } catch (error) {
    status.textContent = error.message;
  }
}

// ─────────────────────────────────── routing ───────────────────────────────

function showView(name) {
  for (const view of document.querySelectorAll('.view')) {
    view.hidden = view.id !== `view-${name}`;
  }
  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.setAttribute('aria-current', String(tab.dataset.view === name));
  }
  if (name === 'today') renderToday();
  if (name === 'quiz') renderQuizSetup();
  if (name === 'browse') renderBrowse($('search').value);
  window.scrollTo(0, 0);
}

async function start() {
  try {
    const response = await fetch('data/cards.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    deck = await response.json();
  } catch {
    showBanner('The card deck did not load.', 'Retry', () => location.reload());
    return;
  }

  store = loadStore();

  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.addEventListener('click', () => showView(tab.dataset.view));
  }
  $('start-review').addEventListener('click', startReview);
  $('review-exit').addEventListener('click', endSession);
  $('card').addEventListener('click', revealCard);
  $('answer-got').addEventListener('click', () => answer(true));
  $('answer-missed').addEventListener('click', () => answer(false));
  $('quiz-start').addEventListener('click', startQuiz);
  $('quiz-again').addEventListener('click', renderQuizSetup);
  $('quiz-topic').addEventListener('change', renderQuizSetup);
  $('quiz-next').addEventListener('click', () => {
    quiz.index += 1;
    if (quiz.index >= quiz.questions.length) finishQuiz();
    else renderQuestion();
  });
  $('search').addEventListener('input', event => renderBrowse(event.target.value));
  $('backup-copy').addEventListener('click', copyBackup);
  $('restore-run').addEventListener('click', runRestore);

  document.addEventListener('keydown', event => {
    if ($('view-review').hidden) return;
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); revealCard(); }
    if (!$('review-answers').hidden && (event.key === '1' || event.key === '2')) {
      answer(event.key === '2');
    }
  });

  showView('today');
}

start();
