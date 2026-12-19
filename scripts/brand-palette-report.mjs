// Summarise the computed colours recorded by brand-mobile-audit.mjs against Ink's palette.
// Usage: node scripts/brand-palette-report.mjs reports/<run>/results.jsonl
import { readFileSync } from 'node:fs';
import { inPalette } from './ink-palette.mjs';
const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line));
const found = new Map();
for (const row of rows) for (const colour of row.colours || []) {
  if (inPalette(colour.hex, row.theme)) continue;
  const key = `${row.theme} ${colour.hex} ${colour.role}`;
  const entry = found.get(key) || { count: 0, pages: new Set(), samples: new Set() };
  entry.count += colour.count; entry.pages.add(row.name); if (entry.samples.size < 4) entry.samples.add(colour.sample);
  found.set(key, entry);
}
const sorted = [...found].sort((a, b) => b[1].pages.size - a[1].pages.size || b[1].count - a[1].count);
console.log(`${sorted.length} off-palette colour/role pairs`);
for (const [key, entry] of sorted) console.log(`${key}  pages=${entry.pages.size} uses=${entry.count}  ${[...entry.pages].slice(0, 6).join(',')}\n      ${[...entry.samples].join(' | ').slice(0, 260)}`);
