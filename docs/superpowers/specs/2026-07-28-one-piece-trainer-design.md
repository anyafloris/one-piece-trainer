# Log Pose: One Piece study trainer (design)

- **Date:** 2026-07-28
- **Status:** approved (brainstorm), pending implementation plan
- **Owner:** Anya
- **Repo:** `Projects/one-piece-trainer/` (new, standalone)
- **Deadline driver:** live reporting at One Piece Day 2026, roughly 30 days out

## 1. Problem

Anya knows One Piece basics and will be live reporting from the scene at One Piece
Day 2026. Live reporting means recalling names, arcs, bounties, plot threads and
production facts cold, on camera or in text, with no time to look things up. She
needs a study tool that reliably moves her from "knows the basics" to
"reporting-ready" inside 30 days, at a daily cost small enough that she actually
uses it every day.

Secondary need: at the event itself, fast lookup. A tool that only drills but
cannot answer "wait, what was Buggy's title again?" in five seconds is doing half
the job.

## 2. Goals

1. A 30-day study path that fits 10 to 15 minutes per day on a phone.
2. Coverage of characters, arcs, major plotlines, series facts and Oda, current
   through the latest manga chapters.
3. Reference pictures for characters, places, items and ships.
4. On-demand self-testing with per-topic readiness, so weak areas are visible
   before the event rather than during it.
5. Fast in-app lookup usable at the event.
6. Factual accuracy sufficient for public reporting.

## 3. Non-goals (YAGNI)

Deliberately excluded, each recoverable later if the 30 days reveal a real need:

- Accounts, login, cross-device sync
- Offline mode / service worker
- Push or scheduled notifications (a native iOS reminder does this better)
- Gamification beyond a day streak
- Audio, video, or clip embedding
- Any build step, bundler, framework, or runtime dependency

## 4. Decisions and alternatives ruled out

| Fork | Chosen | Ruled out, and why |
|---|---|---|
| Story coverage | Everything, including current manga (Final Saga / Elbaph) | Anime-only and spoiler-light coverage both leave gaps precisely where event announcements will land. Spoilers accepted. |
| Primary device | Phone | Laptop-only is simpler to deliver but studying only happens at a desk, which kills a 30-day habit. |
| Daily budget | 10 to 15 min, deck about 430 cards | 20 to 30 min (600+ cards) risks abandonment; 5 min (250 cards) underserves reporting depth. |
| Study mechanics | Flashcards drive learning, quiz checks readiness | Quiz-first trains 1-of-4 recognition, which is weaker than cold recall and does not match live reporting. Flashcards-only gives no readiness signal. |
| Hosting and images | Public GitHub Pages repo, thumbnails committed locally | Claude Artifact: cannot load remote images, so all art must be inlined, giving a 3 to 5 MB page that is slow on cellular and awkward to update. Local file plus wiki hotlinks: link rot mid-month and manual AirDrop for every update. |
| Spaced repetition | Five-box Leitner | SM-2 / FSRS optimize multi-year retention and need tuning; for a fixed 30-day horizon they add algorithmic risk for negligible gain. |

## 5. Architecture

Plain static site, no build step, no dependencies. Matches the existing
`kindred` and `mallorys-website` pattern in this workspace.

```
one-piece-trainer/
  index.html            app shell, all four views
  app.css               styling (mobile-first)
  app.js                UI wiring, rendering, event handling
  scheduler.js          pure logic: queue building, box transitions, backup codec
  data/cards.json       the deck
  data/order.lock       committed card-id order, guards the backup codec
  images/               about 250 JPEG thumbnails, max 480px wide
  scripts/validate.js   deck integrity gate (node, no deps)
  scripts/test-scheduler.js  assertions over scheduler.js (node, no deps)
  scripts/fetch-images.js    one-time image fetch and resize (shells out to sips)
  package.json          only `{"type": "module"}`, no dependencies
  README.md             how to run, study, back up, and publish
```

The image pipeline resizes with `sips`, which ships with macOS, keeping the
zero-dependency rule intact. JPEG rather than WebP for a checked reason: `sips
--formats` on this machine lists WebP as read-only and JPEG as writable, so WebP
would have required adding an encoder dependency to save about 30% per file. Not
worth it at 480px thumbnails.

**Why `scheduler.js` is separate from `app.js`:** the scheduling math is the one
place where a silent bug ruins the whole 30 days, and it is the only part worth
unit testing. Keeping it as an ES module with no DOM access lets node import it
directly for tests and the browser load it with `<script type="module">`, with no
tooling in between. `app.js` owns everything that touches the DOM and is verified
by driving the real app instead.

### Screens

Single page. Four views, but only **three tabs** in the bottom bar
(thumb-reachable): Today, Quiz, Browse. Review is not a tab, because Today
already owns the entry point into it and two doors into one flow is clutter.

1. **Today** (home, tab 1): countdown to One Piece Day, "Start review" button
   with due count, day streak, per-topic mastery bars, overall readiness
   percentage. Once every card has been introduced, this view swaps its guidance
   to final-week mode: weakest topics first, with one-tap quiz shortcuts.
2. **Review** (full-screen, launched from Today, no tab bar while active): one
   card at a time. Front, tap to flip, then `Got it` or `Missed it`. Session
   progress indicator and an exit control. No other chrome. Exiting mid-session
   keeps all answers already given; a session is never all-or-nothing.
3. **Quiz** (tab 2): 10 multiple-choice questions, all topics or one topic. Score
   and per-topic breakdown at the end.
4. **Browse** (tab 3): search field plus topic-grouped list, tap to expand a card
   with its picture. This is the event-day lookup surface, so it must be reachable
   in one tap from anywhere and must never depend on a study session being active.

## 6. Data model

`data/cards.json`:

```json
{
  "deckVersion": 1,
  "cards": [
    {
      "id": "sh-luffy-dream",
      "topic": "straw-hats",
      "priority": 1,
      "front": "What is Luffy's dream, in his own words?",
      "back": "To become King of the Pirates ...",
      "image": "images/luffy.jpg",
      "imageSide": "back",
      "tags": ["luffy", "captain"],
      "source": "https://onepiece.fandom.com/wiki/Monkey_D._Luffy",
      "quiz": {
        "question": "...",
        "distractors": ["...", "...", "..."]
      }
    }
  ]
}
```

Field rules:

- `id`: unique, stable, kebab-case ASCII only (letters, digits, hyphen).
- `topic`: one of the nine fixed topic keys in section 7.
- `priority`: `1` must-know, `2` should-know, `3` nice-to-know. Drives
  introduction order and readiness weighting.
- `image`: optional. `imageSide` is `"front"` for picture-recognition cards
  ("Who is this?") and `"back"` for reference-only pictures. Defaults to `"back"`.
- `source`: optional in the schema, required in practice for any card asserting a
  number, date or record, so a claim can be re-checked before it is said out loud.
- `quiz`: optional. Present means the card can appear in quiz mode with a
  hand-written question and three hand-picked distractors.

**Card array order is append-only.** New cards are appended, never inserted, and
existing ids never move position. `validate.js` enforces this by comparing against
a committed `data/order.lock` list of ids. This is what makes the compact backup
code in section 9 safe.

## 7. Deck composition (about 430 cards)

| Topic key | Cards | Scope |
|---|---|---|
| `straw-hats` | 60 | Each crew member: history, dream, powers, bounty, role |
| `characters` | 120 | Emperors, former Warlords, Marines, Revolutionaries, villains, allies, Gorosei and Imu |
| `arcs` | 70 | Every arc and saga: location, events, significance |
| `plotlines` | 40 | Void Century, Will of D, Joy Boy, Poneglyphs, Ancient Weapons, the One Piece itself |
| `devil-fruits` | 40 | Major fruits, users, types, awakenings |
| `places` | 30 | Grand Line structure, Red Line, Calm Belt, key islands, the four seas |
| `items-ships` | 20 | Going Merry, Thousand Sunny, named weapons, treasures |
| `oda` | 30 | Career, SBS, records, work habits, Jump history, influences |
| `franchise` | 20 | Films, live action, milestones, One Piece Day history, current releases |

Quiz coverage target: roughly 180 authored `quiz` blocks plus roughly 150
auto-generated picture-recognition questions. Auto-generated recognition
questions take their three distractors from other cards in the same topic, which
keeps them plausible without hand authoring.

Cards are authored one topic at a time, and each topic batch is validated and
committed before the next begins. This is not just project hygiene: a wrong fact
is far cheaper to catch inside a 40-card batch that was just researched than
inside a 430-card dump, and topic-sized commits keep the deck reviewable if Anya
wants to spot-check the content herself.

### Accuracy approach

Two safeguards, because these facts will be said in public:

1. **Verified authoring, not recalled authoring.** Every hard fact (bounty
   figures, dates, chapter and volume numbers, records, spellings) is checked
   against the One Piece Wiki while the card is written, and the checked URL goes
   in `source`. Cards are not written from model memory.
2. **A live "right now" slice.** Part of the `franchise` topic is authored from
   web research at build time covering the state of the manga, anime and
   franchise as of late July 2026. This is the material live reporting leans on
   most and the material most likely to be stale in any training data.

## 8. Learning engine

Five Leitner boxes with doubling intervals:

| Box | Next interval |
|---|---|
| 1 | 1 day |
| 2 | 2 days |
| 3 | 4 days |
| 4 | 8 days |
| 5 | 16 days |

Transitions:

- `Got it`: box + 1 (capped at 5), next due = today + interval(new box).
- `Missed it`: box reset to 1, due tomorrow, and the card is re-queued once more
  at the end of the current session (a single relearn pass, never a loop).

Daily queue construction:

1. All seen cards with `due <= today`, sorted by box ascending, then priority
   ascending.
2. Top up with unseen cards, priority ascending, up to `newPerDay`.
3. Hard session cap of 65 cards. Overflow is not rescheduled or penalized: it
   stays due, so it simply appears in the next session.

`newPerDay` is computed from the calendar rather than hardcoded:

```
if unseenCount == 0:  newPerDay = 0               // deck fully introduced, review only
else:
  daysLeft  = max(1, daysUntil(EVENT_DATE) - 7)   // reserve a 7-day review buffer
  needed    = ceil(unseenCount / daysLeft)
  newPerDay = clamp(needed, 5, 30)
```

The `unseenCount == 0` guard is not decorative: without it the floor of 5 keeps
asking for new cards after the deck is exhausted, and past the event date
`daysUntil` goes negative, which the `max(1, ...)` then silently turns into
"introduce everything today". Both cases are covered by tests in section 11.

If `needed` exceeds 30, the schedule cannot fit the full deck and the app says so
plainly on Today: it front-loads priority 1, then 2, and states that some
priority 3 cards may not be introduced before the event. This keeps the tool
honest under a compressed calendar instead of silently dropping material, and it
is why `EVENT_DATE` uncertainty (section 12) does not break the design.

At about 430 cards and 20 new per day the deck is fully introduced around day 22,
leaving a review-only buffer week. Steady-state daily load lands near 55 to 65
cards, which at roughly 12 seconds per card is the 10 to 15 minute target.

**Dates are stored as local-date keys (`YYYY-MM-DD`), never as timestamps.** Due
dates, streak days and the backup base date are all logical day keys computed
once in local time. This is the same defect class as Balm's OI-246: recomputing a
logical day from a stored instant drifts across timezones and midnight boundaries,
which here would corrupt a study streak or hide a day's queue.

**Streak** means consecutive local-date keys on which at least one card was
answered, in review or in a quiz. Answering three cards counts; the queue does not
have to be cleared. There is no grace day. A generous definition is the right call
because the streak's only job is to get her to open the app daily, and a streak
that punishes a busy Tuesday is the thing people quit on.

### Quiz mode and readiness

- 10 questions per round, all topics or a single topic.
- Question selection is weighted toward low-box cards and low-mastery topics.
- A wrong quiz answer demotes the card to box 1. A correct answer does **not**
  promote it. The asymmetry is deliberate: recognizing one of four options is
  weaker evidence than cold recall, so quizzes may add review work but can never
  remove it.
- Topic mastery = mean of `(box - 1) / 4` across the topic's cards, as a
  percentage. Unseen cards count as box 1, so mastery starts at zero.
- Overall readiness = the same mean weighted by priority (priority 1 counts 3x,
  priority 2 counts 2x, priority 3 counts 1x).

## 9. Persistence and backup

Progress lives in `localStorage` under one key. No account, no server.

Losing three weeks of progress would be a real loss, so there is an explicit
backup path: a **Backup** button copies a compact code to the clipboard for
pasting anywhere durable (Notes, a message to self), and a **Restore** field
accepts it back. This is also the manual way to carry progress between phone and
laptop.

Code format, positional and deliberately compact:

```
OP1|<deckVersion>|<baseDateKey>|<payload>
```

`payload` holds two characters per card in deck order: box digit (`0` for unseen,
`1` to `5`), then days-until-due as a single base36 character clamped to 35 (`0`
for unseen). About 430 cards yields roughly 900 characters, which is pasteable
rather than a wall of JSON.

Restore is all-or-nothing and fully validated before anything is applied. The
header must parse, the payload length must be even and no longer than the current
deck (two characters per card), the base date must be a valid date key, and every
character must be in range. Any failure applies nothing and names the reason.

A payload shorter than the current deck is valid, not an error: it means the
backup predates a deck update. It restores by position across the prefix it
covers, and the app reports how many newer cards were left unseen. This is the
whole reason the card order is append-only. Without that guarantee a positional
restore would map progress onto the wrong cards, which is worse than refusing,
because it fails silently and looks like it worked.

## 10. Error handling

| Condition | Behavior |
|---|---|
| `localStorage` unavailable or full (private browsing, quota) | App runs from memory and shows a one-time banner that progress will not persist |
| Saved state corrupt or schema-mismatched | Never silently wiped. Preserved under a `save.corrupt.<timestamp>` key, session starts fresh, banner offers Restore |
| `data/cards.json` fails to load | Explicit message with a Retry button, no blank screen |
| A missing or failed image | `onerror` hides the image element only; the card stays usable |
| Invalid backup code | Named reason, nothing applied |

## 11. Verification plan

Nothing ships on "I believe this works".

1. `node scripts/validate.js`, in two tiers so the gate stays runnable:
   - **Fatal (non-zero exit):** duplicate or non-ASCII ids, missing required
     fields, `topic` or `priority` out of range, a referenced image file that does
     not exist, `order.lock` mismatch, a `quiz` block without exactly three
     distractors, or a distractor equal to the correct answer.
   - **Warning (exit zero, printed list):** a card whose text contains a digit or
     a year but has no `source`. This is a digit heuristic, so it will flag
     harmless cases like "one of five". It exists to make an unsourced factual
     claim visible before it is said on camera, which a human then judges. Making
     it fatal would mean either a per-card opt-out field or authors deleting
     numbers to appease the linter.
2. `node scripts/test-scheduler.js`: assertions over the pure functions. Box
   transitions in both directions, relearn queued exactly once, queue ordering
   and session cap, `newPerDay` math including the compressed-calendar clamp, the
   `unseenCount == 0` case, a past `EVENT_DATE`, backup encode and decode
   round-trip, short-payload prefix restore, corrupt-code rejection, and date-key
   arithmetic across a month boundary.
3. Browser drive by Claude before handoff: a full review session, a quiz round,
   backup then restore into a cleared store, browse search, and a forced image
   failure.
4. One consolidated phone smoke checklist for Anya at the end, per the
   device-independent-first rule: no interleaved device pauses during the build.

## 12. Open items

One genuinely open item:

1. **One Piece Day 2026 exact date, and Anya's reporting dates.** Verified by web
   search at implementation start, never guessed. Anya put the event about a month
   out, while the franchise has historically held it in early August, so the two
   need reconciling before the countdown means anything. If the real date is
   nearer than 30 days, section 8's `newPerDay` math absorbs it and the app says
   the schedule is compressed rather than pretending otherwise. `EVENT_DATE` is a
   single constant in `app.js`.

Settled by the approved design, and noted here only because both are trivially
reversible: the app is named **Log Pose** (appears in `index.html` and
`README.md` only), and the repo is **`one-piece-trainer`**, which becomes part of
the published URL.

## 13. Accepted risks

- **Public repo.** GitHub Pages on a free account can only publish from a public
  repository, so the site URL is public, though unguessable in practice. Nothing
  sensitive is in it.
- **Thumbnail re-hosting.** About 250 low-resolution thumbnails from the One
  Piece Wiki are committed to that public repo. This is the standard fan-project
  pattern for a non-commercial personal study aid, and the site credits
  Eiichiro Oda and Shueisha via the wiki, but it is redistribution rather than
  hotlinking. Chosen anyway because hotlinking fails exactly when the tool is
  needed most, at the event on cellular. Reversible: swap `image` values for wiki
  URLs and drop `images/` if it ever becomes a concern.
