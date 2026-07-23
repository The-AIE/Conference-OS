#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * extract-ata-2025-source.mjs
 *
 * Builds the canonical All Things Open AI 2025 import document (plus
 * the real 2026 sponsor roster) by merging, mechanically and without
 * hand-copying any record:
 *
 *   1. allthingsai-org's typed archive modules (SESSIONS_2025,
 *      SPEAKERS_2025, SPONSORS_2025, SPONSORS_2026), loaded through
 *      tsx's TypeScript loader — same contract as
 *      extract-ata-2026-source.mjs;
 *   2. prisma/seed-data/wp-schedule-2025.json — the timetable JSON that
 *      the retired WordPress site embeds in its /schedule page
 *      (authoritative source for day/time/track/room and on-schedule
 *      speaker names; scraped 2026-07-22);
 *   3. prisma/seed-data/talk-speakers-2025.json — speaker slugs +
 *      WP headshot URLs scraped from each /talk/<slug>/ page's
 *      session-speaker-card markup (2026-07-22).
 *
 * The archive scrape shipped with nav chrome and mailing-list
 * boilerplate baked into titles/descriptions/bios; the helpers in
 * ata-2025-mapping.mjs strip those. Emits one JSON document on stdout:
 *   { sessions, speakers, sponsors2025, sponsors2026, skipped }
 *
 * Must be invoked through tsx (it imports .ts files):
 *   npx tsx scripts/extract-ata-2025-source.mjs [path/to/allthingsai-org]
 *
 * Called as a subprocess by import-ata-2025.mjs, which is plain Node
 * and falls back to the cached prisma/seed-data/ata-2025-import.json
 * when the sibling repo isn't present.
 */

import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import {
  parseWpDay,
  parseWpTime,
  parseCat,
  mapSessionType,
  sessionSlugFor,
  stripBoilerplate,
  stripTitlePrefix,
  cleanDescription,
  absoluteAsset,
  nameKey,
} from './ata-2025-mapping.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.join(__dirname, '..', 'prisma', 'seed-data');

const repoRoot = process.argv[2] || '/Users/mrhinkle/allthingsai-org';
const lib = (f) => pathToFileURL(path.join(repoRoot, 'client/src/lib', f)).href;

const [sessionsMod, speakersMod, sponsors25Mod, sponsors26Mod] = await Promise.all([
  import(lib('sessions-data-2025.ts')),
  import(lib('speakers-data-2025.ts')),
  import(lib('sponsors-data-2025.ts')),
  import(lib('sponsors-data.ts')),
]);

for (const [name, mod] of [
  ['SESSIONS_2025', sessionsMod],
  ['SPEAKERS_2025', speakersMod],
  ['SPONSORS_2025', sponsors25Mod],
  ['SPONSORS_2026', sponsors26Mod],
]) {
  if (!Array.isArray(mod[name])) {
    throw new Error(`${name} (array export) not found under ${repoRoot}`);
  }
}

const wpSchedule = JSON.parse(
  fs.readFileSync(path.join(SEED_DIR, 'wp-schedule-2025.json'), 'utf-8')
);
const talkSpeakers = JSON.parse(
  fs.readFileSync(path.join(SEED_DIR, 'talk-speakers-2025.json'), 'utf-8')
);

// ── speaker lookup tables ────────────────────────────────────────────

const speakersBySlug = new Map();
const speakersByName = new Map();
for (const sp of speakersMod.SPEAKERS_2025) {
  const rec = {
    slug: sp.slug,
    name: sp.name,
    title: stripBoilerplate(sp.title) || null,
    company: sp.company || null,
    bio: stripBoilerplate(sp.bio) || null,
    image: absoluteAsset(sp.image),
    linkedinUrl: sp.linkedinUrl || null,
    twitterUrl: sp.twitterUrl || null,
  };
  speakersBySlug.set(sp.slug, rec);
  speakersByName.set(nameKey(sp.name), rec);
}

/** Resolve one speaker for a session, best source first. */
function resolveSpeaker({ speakerSlug, name, photo }) {
  const rec =
    (speakerSlug && speakersBySlug.get(speakerSlug)) ||
    (name && speakersByName.get(nameKey(name)));
  if (!rec) return name ? { name, title: null, company: null, bio: null, image: photo || null, linkedinUrl: null } : null;
  return { ...rec, image: rec.image || photo || null };
}

// ── merge timetable + descriptions + speakers ────────────────────────

const detailBySlug = new Map(sessionsMod.SESSIONS_2025.map((s) => [s.slug, s]));
const UTILITY_KINDS = new Set(['break', 'registration', 'socials']);

const merged = new Map(); // final slug → session record
const usedDetailSlugs = new Set();

for (const slot of wpSchedule) {
  const day = parseWpDay(slot.day);
  const { startTime, endTime } = parseWpTime(day, slot.start, slot.end);
  const cat = parseCat(slot.cat);
  const isUtility = UTILITY_KINDS.has(cat.kind);
  const slug = sessionSlugFor(slot.slug, day, startTime, isUtility);

  if (merged.has(slug)) {
    // Multi-block sitting of the same session (all-day workshops):
    // keep first start, extend to the latest end.
    const prior = merged.get(slug);
    if (endTime > prior.endTime) prior.endTime = endTime;
    continue;
  }

  const detail = detailBySlug.get(slot.slug);
  if (detail) usedDetailSlugs.add(slot.slug);

  const fromTalkPage = talkSpeakers[slot.slug] || [];
  const fromTimetable = (slot.speakers || []).map((name) => ({ name }));
  // Talk-page cards carry slugs+photos; timetable carries names only.
  // Union them, talk-page entries first, deduped by normalized name.
  const seenNames = new Set();
  const speakers = [];
  for (const cand of [...fromTalkPage, ...fromTimetable]) {
    const resolved = resolveSpeaker(cand);
    if (!resolved) continue;
    const key = nameKey(resolved.name);
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    speakers.push(resolved);
  }

  merged.set(slug, {
    slug,
    title: stripTitlePrefix(slot.title || detail?.title || ''),
    description: detail ? cleanDescription(detail.description, detail.title) : null,
    day,
    startTime,
    endTime,
    track: cat.track,
    room: cat.room,
    sessionType: mapSessionType(cat, slot.title),
    speakers,
  });
}

// Archive session pages that never appear on the timetable (mostly
// "TBA"/"TBD" placeholders, plus a couple of withdrawn talks) — never
// imported (no start time; placeholders are forced content), listed for
// transparency.
const skipped = [...detailBySlug.keys()].filter((s) => !usedDetailSlugs.has(s));

const mapSponsor = (sp) => ({
  slug: sp.slug,
  name: sp.name,
  website: sp.website || null,
  description: stripBoilerplate(sp.description) || null,
  logo: absoluteAsset(sp.logo),
  tier: sp.tier || null,
});

process.stdout.write(
  JSON.stringify(
    {
      generatedFrom: {
        repo: 'allthingsai-org client/src/lib (2025 archive modules)',
        timetable: 'https://2025.allthingsai.org/schedule embedded JSON (cached 2026-07-22)',
        talkPages: 'https://2025.allthingsai.org/talk/<slug>/ speaker cards (cached 2026-07-22)',
      },
      sessions: [...merged.values()],
      speakers: [...speakersBySlug.values()],
      sponsors2025: sponsors25Mod.SPONSORS_2025.map(mapSponsor),
      sponsors2026: sponsors26Mod.SPONSORS_2026.map(mapSponsor),
      skipped,
    },
    null,
    1
  )
);
