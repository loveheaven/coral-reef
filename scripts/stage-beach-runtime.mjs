// Preserve legacy R2 objects for cached clients without Meshopt support.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const directory = new URL('../model/runtime/', import.meta.url);
await mkdir(directory, { recursive: true });
const assets = {};
for (const name of ['emerald_green_bikini', 'teal_bikini_model', 'floral_bikini_seated', 'sasha']) {
  const source = await readFile(new URL('../model/' + name + '.glb', import.meta.url));
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
  const filename = name + '-' + hash + '.glb';
  await writeFile(new URL(filename, directory), source);
  assets[name] = { url: '/model/runtime/' + filename };
}
await writeFile(new URL('beach-report.json', directory), JSON.stringify(assets));
