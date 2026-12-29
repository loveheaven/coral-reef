// Copy the decimated yacht (original model/small_yacht.glb stays untouched) into a content-hashed runtime object.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const source = await readFile(new URL('../model/small_yacht_optimized.glb', import.meta.url));
const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
const directory = new URL('../model/runtime/', import.meta.url);
const filename = 'small-yacht-' + hash + '.glb';
await mkdir(directory, { recursive: true });
await writeFile(new URL(filename, directory), source);
await writeFile(new URL('yacht-report.json', directory), JSON.stringify({ url: '/model/runtime/' + filename }));
