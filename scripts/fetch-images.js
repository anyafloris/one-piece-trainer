// One-off image fetcher. For each card with an imageWiki page title, asks the
// One Piece Wiki API which image belongs to that page, downloads the pre-scaled
// thumbnail, and converts it to JPEG with macOS sips (no dependencies).
//
// Idempotent: anything already in images/ is skipped, so re-running after adding
// a topic batch only fetches the new cards.
//
// Do NOT switch this to /wiki/Special:FilePath/<file> URLs. That route answers
// 403 to scripted requests (verified 2026-07-28). The api.php route below is the
// supported path, and it has the side benefit of self-healing when the wiki
// changes a character's infobox image.
import { readFileSync, existsSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://onepiece.fandom.com/api.php';
const UA = 'log-pose-study-tool/1.0 (personal study project)';
const MAX_EDGE = 480;
const TITLES_PER_REQUEST = 50; // the API's documented cap

const deck = JSON.parse(readFileSync(join(root, 'data/cards.json'), 'utf8'));
mkdirSync(join(root, 'images'), { recursive: true });

const withPictures = deck.cards.filter(card => card.image);
const targets = withPictures
  .filter(card => card.imageWiki && !existsSync(join(root, card.image)))
  .map(card => ({ id: card.id, path: card.image, title: card.imageWiki }));
const skipped = withPictures.length - targets.length;

if (targets.length === 0) {
  console.log(`nothing to fetch: ${skipped} picture(s) already present`);
  process.exit(0);
}

// Resolve page titles to thumbnail URLs, batched. The API keys its response by
// normalised title, so match on what it returns rather than what we sent.
const thumbnails = new Map();
for (let offset = 0; offset < targets.length; offset += TITLES_PER_REQUEST) {
  const batch = targets.slice(offset, offset + TITLES_PER_REQUEST);
  const query = new URLSearchParams({
    action: 'query',
    prop: 'pageimages',
    format: 'json',
    pithumbsize: String(MAX_EDGE),
    titles: batch.map(target => target.title).join('|'),
  });
  const response = await fetch(`${API}?${query}`, { headers: { 'User-Agent': UA } });
  if (!response.ok) throw new Error(`wiki API returned HTTP ${response.status}`);
  const payload = await response.json();
  for (const page of Object.values(payload?.query?.pages ?? {})) {
    if (page.thumbnail?.source) thumbnails.set(page.title, page.thumbnail.source);
  }
}

let fetched = 0;
const failures = [];

for (const target of targets) {
  const source = thumbnails.get(target.title);
  if (!source) {
    failures.push(`${target.id}: the wiki has no page image for "${target.title}"`);
    continue;
  }

  const outPath = join(root, target.path);
  const tempPath = `${outPath}.download`;
  try {
    const response = await fetch(source, { headers: { 'User-Agent': UA } });
    if (!response.ok) throw new Error(`HTTP ${response.status} downloading thumbnail`);
    writeFileSync(tempPath, Buffer.from(await response.arrayBuffer()));

    // The CDN content-negotiates and may hand back WebP regardless of the URL
    // extension. sips reads WebP even though it cannot write it, so converting
    // to JPEG here needs no special case.
    execFileSync('sips', [
      '-Z', String(MAX_EDGE),
      '-s', 'format', 'jpeg',
      '-s', 'formatOptions', 'normal',
      tempPath, '--out', outPath,
    ], { stdio: 'pipe' });

    unlinkSync(tempPath);
    fetched += 1;
    console.log(`  fetched ${target.path}  (${target.title})`);
  } catch (error) {
    if (existsSync(tempPath)) unlinkSync(tempPath);
    failures.push(`${target.id}: ${error.message}`);
  }
}

console.log(`\nfetched ${fetched}, skipped ${skipped} already present, ${failures.length} failed`);
if (failures.length) {
  console.error('\nFailures (the card still works without its picture, but fix these):');
  for (const failure of failures) console.error(`  x ${failure}`);
  process.exit(1);
}
