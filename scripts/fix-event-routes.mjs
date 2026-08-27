/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import fs from 'fs';

const files = [
  'src/app/(public)/layout.tsx',
  'src/app/(public)/events/[eventSlug]/recap/RecapClient.tsx',
  'src/app/(public)/events/[eventSlug]/speakers/page.tsx',
  'src/app/(public)/events/[eventSlug]/confirmation/page.tsx',
  'src/app/(public)/events/[eventSlug]/policies/[policyKey]/page.tsx',
  'src/app/(public)/events/[eventSlug]/policies/page.tsx',
  'src/app/(public)/events/[eventSlug]/register/register-client.tsx',
  'src/app/(public)/events/[eventSlug]/virtual/[sessionId]/page.tsx',
  'src/app/(public)/events/[eventSlug]/scholarships/apply/page.tsx',
  'src/app/(public)/events/[eventSlug]/scholarships/confirm/page.tsx',
  'src/app/(public)/events/[eventSlug]/scholarships/page.tsx',
  'src/app/(public)/events/[eventSlug]/page.tsx',
  'src/components/speaker-card.tsx',
];

// Plain-string replacements — a template literal that starts a public event
// route right after the backtick. Order matters: longest/most specific first
// so we don't double-prefix.
const backtickReplacements = [
  ['`/${eventSlug}', '`/events/${eventSlug}'],
  ['`/${event.slug}', '`/events/${event.slug}'],
  ['`/${params.eventSlug}', '`/events/${params.eventSlug}'],
];

let totalChanges = 0;
for (const rel of files) {
  const path = rel;
  let content = fs.readFileSync(path, 'utf8');
  let changes = 0;
  for (const [from, to] of backtickReplacements) {
    let idx = 0;
    while ((idx = content.indexOf(from, idx)) !== -1) {
      content = content.slice(0, idx) + to + content.slice(idx + from.length);
      idx += to.length;
      changes++;
    }
  }
  if (changes > 0) {
    fs.writeFileSync(path, content, 'utf8');
    console.log(`${rel}: ${changes} replacement(s)`);
    totalChanges += changes;
  } else {
    console.log(`${rel}: no matches`);
  }
}
console.log(`TOTAL: ${totalChanges}`);
