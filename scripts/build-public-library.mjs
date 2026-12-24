// Regenerates src/data/library.json (the public, guest-readable devotional
// library) from the editorial source of truth, data/dwj_354_canonical_library.json.
// Text is copied verbatim -- never rewritten. Only published (active) rows are
// included, and only the fields the guest experience renders.
//   node scripts/build-public-library.mjs
import { readFileSync, writeFileSync } from 'node:fs'
const src = JSON.parse(readFileSync('data/dwj_354_canonical_library.json', 'utf8')).dinners
const out = src
  .filter(d => d.active !== false)
  .map(d => ({
    id: d.id,
    r: d.verse_ref,
    c: d.category,
    v: d.verse_text,
    x: d.context_text,
    q: [d.question_level_1, d.question_level_2, d.question_level_3].filter(Boolean),
    p: d.prayer_level_1
  }))
writeFileSync('src/data/library.json', JSON.stringify(out))
console.log(`wrote ${out.length} published dinners`)
