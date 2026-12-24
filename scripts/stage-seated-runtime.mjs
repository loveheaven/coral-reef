// A new decoder requirement needs a new object key, not an overwritten legacy URL.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const source = await readFile(new URL('../model/bikini_woman_seated.glb', import.meta.url));
const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
const directory = new URL('../model/runtime/', import.meta.url);
const filename = 'bikini-woman-seated-' + hash + '.glb';
await mkdir(directory, { recursive: true });
await writeFile(new URL(filename, directory), source);
await writeFile(new URL('seated-report.json', directory), JSON.stringify({ url: '/model/runtime/' + filename }));
