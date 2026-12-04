// design-lint.mjs — F1-4 gate for new UI surfaces.
// Rules:
//   1. No raw color literals in new UI source (tokens.css is the only source).
//   2. Bare px padding/margin => warning (multiples of 4 via --space-* preferred).
//   3. Every generated new page has exactly one <h1>, and no fake heading elements.
// Run: node scripts/design-lint.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const NEW_UI_DIRS = [
  'src/components/ui',
  'src/pages/tools',
  'src/pages/category',
  'src/pages/tag',
  'src/pages/faq',
  'src/pages/guide',
];
const STYLE_DIRS = []; // new page styles live under the new UI dirs above; legacy site CSS is out of scope
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g;
const SPACING_RE = /(?:padding|margin)(?:-[a-z]+)?\s*:\s*([^;]+)/g;
const FAKE_HEADING_RE = /<(?:div|span)[^>]*class="[^"]*\b(?:h[1-6])\b[^"]*"/g;

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function isTokens(file) {
  return /(^|[\\/])tokens\.css$/.test(file);
}

const errors = [];
const warnings = [];

const sourceFiles = [
  ...NEW_UI_DIRS.flatMap((d) => walk(join(root, d))),
  ...STYLE_DIRS.flatMap((d) => walk(join(root, d))),
].filter((f) => /\.(astro|css|ts|js)$/.test(f) && !isTokens(f));

for (const file of sourceFiles) {
  const text = readFileSync(file, 'utf8');
  const rel = relative(root, file);

  for (const match of text.matchAll(COLOR_RE)) {
    const line = text.slice(0, match.index).split('\n').length;
    errors.push(`${rel}:${line} raw color literal "${match[0]}"`);
  }

  for (const match of text.matchAll(SPACING_RE)) {
    const value = match[1];
    const bare = [...value.matchAll(/(?<![\w-])(\d+)px/g)].filter((m) => !['0', '1'].includes(m[1]));
    if (bare.length && !value.includes('var(--space-')) {
      const line = text.slice(0, match.index).split('\n').length;
      warnings.push(`${rel}:${line} bare px spacing "${value.trim()}"`);
    }
  }
}

const distDirs = ['tools', 'category', 'tag', 'faq', 'guide'].map((d) => join(root, 'dist', d));
for (const dir of distDirs.flatMap(walk).filter((f) => f.endsWith('.html'))) {
  const rel = relative(root, dir);
  const html = readFileSync(dir, 'utf8');
  const h1 = html.match(/<h1(?=[\s>])/g) ?? [];
  if (h1.length !== 1) errors.push(`${rel} expected exactly one <h1>, found ${h1.length}`);
  if (FAKE_HEADING_RE.test(html)) errors.push(`${rel} contains a div/span fake heading`);
}

for (const warning of warnings) console.warn(`WARN  ${warning}`);
for (const error of errors) console.error(`FAIL  ${error}`);

if (errors.length) {
  console.error(`\ndesign-lint: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`design-lint: OK (${warnings.length} warning(s))`);
