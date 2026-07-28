# Log Pose

A One Piece study trainer, built to get you from "I know the basics" to
reporting-ready for **One Piece Day '26 on 22 and 23 August** at Makuhari Messe.

Open it on your phone, spend about ten minutes a day, and search it on the day
itself when someone asks you which chapter the Nika reveal landed in.

**Live at:** https://anyafloris.github.io/one-piece-trainer/

Add it to your home screen (Safari, Share, "Add to Home Screen") so it opens like
an app.

## How to study

**Today** is the home screen. The dial counts down to One Piece Day, with one
tick per day of the run-up: brass ticks are days gone, the pointer is today.

1. Tap **Start review**. The number beside it is how many cards are due.
2. Read the front of the card, answer it in your head, then tap the card.
3. Tap **Got it** or **Missed it**, honestly. Honestly is the whole trick.

Cards you know come back less often (1 day, then 2, 4, 8, 16). Cards you miss go
back to the start of the rotation and reappear once more before the session ends.
That is the entire method, and it works as long as you are honest on step 3.

**Quiz** is for checking yourself. Ten multiple-choice questions, weighted toward
the material you are weakest on, including "who is this?" picture questions. A
wrong answer here sends that card back into tomorrow's review; a right answer does
not let you skip ahead, because recognising one of four options is easier than
recalling something cold on camera.

**Browse** is your cheat sheet. Search any name, arc, or term and the answer is
one tap away. This is the screen for the event itself.

### One thing worth doing in week one

Take a **quiz on Everything** around day 7. If you score below about 80% on the
core material, the deck is too big or the intervals too generous, and there is
still time to change it. Tell me the score and I will adjust.

## Back up your progress

Progress lives only in the browser you are using. It is not on a server and there
is no account, so clearing your browser data would take three weeks of work with
it.

In **Browse**, open "Back up or restore progress" and tap **Copy backup code**.
Paste that code into Notes or a message to yourself. It is a short line of text.

To restore it, or to move progress to another device, paste the code into the box
and tap **Restore from code**. If the code is older than the deck, it restores
what it covers and tells you how many newer cards it did not.

Do this once in week one, then whenever you remember.

## Adding or fixing cards

Cards live in `data/cards.json`. Each one looks like this:

```json
{
  "id": "sh-nami-dream",
  "topic": "straw-hats",
  "priority": 1,
  "front": "What is Nami's dream?",
  "back": "To draw a complete map of the entire world.",
  "tags": ["nami", "dream"],
  "source": "https://onepiece.fandom.com/wiki/Nami"
}
```

- **priority** `1` means you would look uninformed not knowing it on camera, `2`
  means a knowledgeable fan would know it, `3` is depth that makes you sound
  authoritative. Only 1 and 2 are scheduled for review; 3 is still searchable and
  quizzable.
- **source** is the page the fact was checked against. Anything with a number,
  date, or record in it should have one, so a claim can be re-checked before you
  say it out loud.
- For a picture card, add `"image": "images/nami.jpg"`, `"imageWiki": "Nami"`
  (the wiki page title, not a link), and `"label": "Nami"`. Add
  `"imageSide": "front"` to make it a "who is this?" card.

**One hard rule: only ever add cards to the end of the list.** Never insert one in
the middle, never reorder, never delete one. Backup codes track cards by position,
so reordering would restore your progress onto the wrong cards. The checker below
enforces this and will stop you.

### After editing cards

Run these two commands in Terminal, from the project folder:

```bash
node scripts/validate.js
```

That checks the deck and prints anything wrong. If it lists ids to append to
`data/order.lock`, copy them in exactly as shown. Warnings are advice; errors stop
the deck from shipping.

```bash
node scripts/fetch-images.js
```

That downloads any new pictures and shrinks them. It skips ones you already have,
so it is safe to run any time.

## Running it on this computer

```bash
npm run serve
```

Then open http://localhost:8123. The app has to be served rather than opened as a
file, because browsers refuse to load the card deck from a bare file path.

## Publishing an update

```bash
git add -A && git commit -m "Add characters batch" && git push
```

GitHub Pages redeploys in a minute or two. Reload the page on your phone to pick
it up. Your progress is untouched by an update, including when the deck grows.

## Checking the machinery still works

```bash
npm test
```

28 tests covering the scheduling logic: the box intervals, what is due when, how
many new cards a day, the streak, and the backup codes. It also simulates 25 days
of study and asserts the daily load stays inside about ten minutes, so if a deck
change would quietly make the sessions too long, this fails.

## How it is built

Plain HTML, CSS, and JavaScript. No framework, no build step, no dependencies at
all, which is why it will still work in a year without maintenance.

- `scheduler.js` holds all the logic and is the only tested part, because a silent
  bug in scheduling would cost the whole run-up.
- `app.js` draws the screens and handles taps.
- `data/cards.json` is the deck; `images/` holds the pictures.
- `docs/superpowers/specs/` explains why it is built this way, including the
  measured reason the deck is sized as it is.

The countdown date is one line near the top of `app.js`:

```js
const EVENT_DATE = '2026-08-22';
```

That targets the Premiere Eve Festival in Japan, the earliest day you might be
reporting. If you are covering the Los Angeles Fest on 25 and 26 August instead,
change it to `'2026-08-25'` and you gain three days.

---

One Piece is created by Eiichiro Oda and published by Shueisha. Reference images
and facts come from the One Piece Wiki. This is a personal study tool and is not
affiliated with the rights holders.
