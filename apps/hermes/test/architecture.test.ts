import { globSync, readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';

/** What each folder in src/ may import from the others. Root files wire things up, so they're exempt. */
const allowed: Record<string, string[]> = {
  channels: [],
  queue: ['db'],
  delivery: ['db', 'channels', 'queue'],
};

const src = resolve('src');
const files = globSync('src/**/*.ts').map((file) => {
  const source = readFileSync(file, 'utf8');
  const relatives = [...source.matchAll(/from '(\.[^']+)'/g)].map((match) =>
    relative(src, resolve(dirname(file), match[1]!)),
  );
  // db is a folder of the shared package.
  const shared = [...source.matchAll(/from '@herald\/shared\/(db\/[^']+)'/g)].map((match) => match[1]!);
  return { file, source, folder: relative(src, file).split('/')[0]!, imports: [...relatives, ...shared] };
});
const inFolders = files.filter(({ folder }) => !folder.endsWith('.ts'));

it('folders import only what they are allowed to', () => {
  expect(inFolders.length).toBeGreaterThan(0);
  const violations = inFolders.flatMap(({ file, folder, imports }) =>
    imports
      .filter((target) => target.includes('/'))
      .filter((target) => ![folder, ...allowed[folder]!].includes(target.split('/')[0]!))
      .map((target) => `${file} imports ${target}`),
  );
  expect(violations).toEqual([]);
});

it('only the wiring knows concrete queues and channels', () => {
  const violations = inFolders
    .filter(({ file }) => !basename(file).endsWith('.module.ts'))
    .flatMap(({ file, imports }) =>
      imports.filter((t) => /(postgres|redis)-queue|(fake|email)-channel/.test(t)).map((t) => `${file} imports ${t}`),
    );
  expect(violations).toEqual([]);
});

it('only the tests know the API', () => {
  expect(files.filter(({ source }) => source.includes('@herald/backend')).map(({ file }) => file)).toEqual([]);
});
