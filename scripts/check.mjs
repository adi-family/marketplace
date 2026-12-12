#!/usr/bin/env node
// Checks apps/marketplace.json before anybody else reads it. `node scripts/check.mjs`; no
// dependencies, so it runs the same here, in the workflow beside it, and on a publisher's laptop.
//
// Two readers refuse a manifest, and this file restates both so a refusal is found at the push
// that caused it rather than on somebody's next sync:
//
//   the installer   mono › crates/adi-marketplace/src/manifest.rs — validates the manifest whole,
//                   so ONE bad entry stops every machine's sync of all of them.
//   the ADI Store   withadi.dev › src/store/manifest.ts — the same rules, then two of its own:
//                   the listing fields are held to their shape, and a version published after
//                   2026-12-12 gives its pictures as https:// URLs (README, "Pictures").
import { readFileSync } from 'node:fs';

const FILE = new URL('../apps/marketplace.json', import.meta.url);

/**
 * The pins that carried a `data:` URI before the Store stopped taking them. A pin is what a
 * version is, so the next release of any of these is not on this list and has to publish https.
 * Nothing is ever added here; a line comes out when its item releases.
 */
const LEGACY_INLINE = new Set([
  'game-2048@dec70b6ddee3cdf3c3c453395e0cb09f957829a0',
  'game-blockfall@69308712236f2da28f7db9cf966dddc79688ab96',
  'game-bricks@f736353c0dcbd81d0e70f18022de6d95ac0ec5f6',
  'game-mines@4bdae6ebe51e1aed695450536f5b4d3fdc46c53f',
  'game-snake@b4bd2350d6a651f8b6b1f09cac083622a465d7eb',
  'invoice-generator@414c0d9de9aa6a9e581b4a85a72dc34721ba7cbd',
  'n8n@849f69350bc041768016d5edd86600dee3b7dc24',
  'n8n-toolbox@233a30ae9cfcfbbf274da3908411fe3e4b24bd1b',
  'rss-reader@1601c9c9e711a92d6d13783af07f0359ead2448f',
]);

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
const FULL_SHA = /^[0-9a-fA-F]{40}$/;
const CATEGORIES = new Set([
  'ai',
  'automation',
  'business',
  'communication',
  'data',
  'design',
  'developer',
  'finance',
  'games',
  'news',
  'productivity',
  'security',
  'utilities',
]);
const MAX_ADDITIONAL_CATEGORIES = 2;

const problems = [];
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
};
const isLines = (value) => Array.isArray(value) && value.every((line) => text(line));
const drawable = (url, video) =>
  url.startsWith('https://') || url.startsWith('data:image/') || (video && url.startsWith('data:video/'));

function check(bundle) {
  const slug = text(bundle.slug) || '(no slug)';
  const bad = (what) => problems.push(`${slug}: ${what}`);

  // ---- what the installer refuses ----
  if (!SAFE_NAME.test(text(bundle.slug)) || bundle.slug !== text(bundle.slug)) bad('`slug` is not one safe path segment');
  if (!text(bundle.name)) bad('no `name`');
  const repo = text(bundle.repo);
  if (!(repo.startsWith('https://') || repo.startsWith('file:///'))) bad('`repo` is not https:// (or file:/// while developing)');
  if (!FULL_SHA.test(text(bundle.commit))) bad('`commit` is not a full 40-hex object name');
  const pictures = [
    ['icon', text(bundle.icon), false],
    ...(bundle.gallery ?? []).flatMap((media, i) => [
      [`gallery[${i}].url`, text(media.url), true],
      [`gallery[${i}].poster`, text(media.poster), true],
    ]),
  ].filter(([, url]) => url);
  for (const [field, url, video] of pictures) {
    if (!drawable(url, video)) bad(`\`${field}\` is neither https:// nor a data: URI`);
  }
  for (const element of bundle.elements ?? []) {
    if (!text(element.kind)) bad('an element with no `kind`');
    if (!SAFE_NAME.test(text(element.name)) || element.name !== text(element.name)) bad(`element name "${element.name}" is not one segment`);
  }

  // ---- what the Store refuses on top ----
  const primaryCategory = text(bundle.category).toLowerCase();
  if (!primaryCategory || !CATEGORIES.has(primaryCategory)) {
    bad(`\`category\` must be one of: ${[...CATEGORIES].join(', ')}`);
  }
  if (bundle.categories !== undefined) {
    if (!Array.isArray(bundle.categories)) {
      bad(`\`categories\` must be a list of up to ${MAX_ADDITIONAL_CATEGORIES} category slugs`);
    } else if (bundle.categories.length > MAX_ADDITIONAL_CATEGORIES) {
      bad(`\`categories\` allows at most ${MAX_ADDITIONAL_CATEGORIES} additional categories`);
    } else {
      const seenCats = new Set([primaryCategory]);
      for (const item of bundle.categories) {
        const cat = text(item).toLowerCase();
        if (!cat || !CATEGORIES.has(cat)) {
          bad(`\`categories\` entry "${item}" is not one of: ${[...CATEGORIES].join(', ')}`);
        } else if (seenCats.has(cat)) {
          bad(`\`categories\` entry "${cat}" duplicates primary or another category`);
        } else {
          seenCats.add(cat);
        }
      }
    }
  }
  const pin = `${text(bundle.slug)}@${text(bundle.commit).toLowerCase()}`;
  const inline = pictures.filter(([, url]) => url.toLowerCase().startsWith('data:')).map(([field]) => field);
  if (inline.length > 0 && !LEGACY_INLINE.has(pin)) {
    bad(`${inline.join(', ')} carried as data: — a new version gives its pictures as https:// URLs (README, "Pictures")`);
  }
  for (const field of ['tagline', 'usage', 'license']) {
    if (bundle[field] !== undefined && typeof bundle[field] !== 'string') bad(`\`${field}\` is not a string`);
  }
  for (const field of ['features', 'requirements']) {
    if (bundle[field] !== undefined && !isLines(bundle[field])) bad(`\`${field}\` is not a list of non-empty strings`);
  }
  if (bundle.faq !== undefined && !(Array.isArray(bundle.faq) && bundle.faq.every((entry) => text(entry?.q) && text(entry?.a)))) {
    bad('`faq` is not a list of { "q", "a" }, both non-empty');
  }
  if (bundle.publisher !== undefined) {
    if (!text(bundle.publisher?.name)) bad('`publisher` has no `name`');
    if (bundle.publisher?.url !== undefined && !text(bundle.publisher.url).startsWith('https://')) bad('`publisher.url` is not https://');
  }
  if (bundle.released !== undefined && !isDay(bundle.released)) bad('`released` is not a day as YYYY-MM-DD');
  if (bundle.changelog !== undefined) {
    if (!Array.isArray(bundle.changelog)) bad('`changelog` is not a list');
    else {
      for (const release of bundle.changelog) {
        if (!text(release?.version)) bad('a `changelog` entry has no `version`');
        if (release?.date !== undefined && !isDay(release.date)) bad('a `changelog` date is not YYYY-MM-DD');
        if (release?.notes !== undefined && !isLines(release.notes)) bad('`changelog[].notes` is not a list of non-empty strings');
      }
    }
  }
  for (const media of bundle.gallery ?? []) {
    if (media.alt !== undefined && typeof media.alt !== 'string') bad('a gallery `alt` is not a string');
  }
}

const manifest = JSON.parse(readFileSync(FILE, 'utf8'));
const bundles = manifest.bundles ?? manifest.apps ?? [];
const seen = new Set();
for (const bundle of bundles) {
  check(bundle);
  if (seen.has(bundle.slug)) problems.push(`${bundle.slug}: listed twice`);
  seen.add(bundle.slug);
}

if (problems.length > 0) {
  console.error(`apps/marketplace.json — ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`apps/marketplace.json — ${bundles.length} bundle(s), nothing refused.`);
