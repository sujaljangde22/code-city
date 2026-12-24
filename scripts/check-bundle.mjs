// Fails when the built site grows past its budget: node scripts/check-bundle.mjs [web/dist]
// Sizes are after gzip, which is what a visitor downloads. Raise a budget only on purpose.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const KIB = 1024;
const assets = path.join(process.argv[2] ?? 'web/dist', 'assets');
const groups = [
  { name: 'start page: script and styles', files: /^index-.*\.(js|css)$/, budget: 45 * KIB },
  { name: '3D view and its worker', files: /^(CityView|worker)-.*\.js$/, budget: 200 * KIB },
];

const files = readdirSync(assets).filter((name) => /\.(js|css)$/.test(name));
const size = (name) => gzipSync(readFileSync(path.join(assets, name)), { level: 9 }).length;
let failed = false;

for (const { name, files: pattern, budget } of groups) {
  const members = files.filter((file) => pattern.test(file));
  const total = members.reduce((sum, file) => sum + size(file), 0);
  // No match means that the build names its files differently now, not that they weigh nothing.
  const ok = members.length > 0 && total <= budget;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${(total / KIB).toFixed(1)} of ${budget / KIB} KiB (${members.join(', ') || 'no such file'})`);
}

const unknown = files.filter((file) => !groups.some(({ files: pattern }) => pattern.test(file)));
if (unknown.length > 0) {
  failed = true;
  console.log(`FAIL without a budget: ${unknown.join(', ')}`);
}
process.exit(failed ? 1 : 0);
