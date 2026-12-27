// Preserve legacy R2 objects for cached clients without Meshopt support.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const directory = new URL('../model/runtime/', import.meta.url);
await mkdir(directory, { recursive: true });
const assets = {};
// Sasha's runtime model is the rigged, 18-clip build (walk/swim/sit choreography in the scene).
const sources = {
  emerald_green_bikini: 'emerald_green_bikini.glb',
  teal_bikini_model: 'teal_bikini_model.glb',
  floral_bikini_seated: 'floral_bikini_seated.glb',
  sasha: 'sasha-rigged-all-anim.glb',
};
for (const [name, file] of Object.entries(sources)) {
  const source = await readFile(new URL('../model/' + file, import.meta.url));
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
  const filename = name + '-' + hash + '.glb';
  await writeFile(new URL(filename, directory), source);
  assets[name] = { url: '/model/runtime/' + filename };
}
await writeFile(new URL('beach-report.json', directory), JSON.stringify(assets));
