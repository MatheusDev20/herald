import { globSync, readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';

/** What each folder in src/ may import from the others. Root files wire things up, so they're exempt. */
const allowed: Record<string, string[]> = {
  db: [],
  tenants: ['db'],
  users: ['db', 'tenants'],
  'api-keys': ['tenants', 'users'],
  limits: ['batches', 'tenants', 'users'],
  messages: ['db', 'tenants', 'users', 'channels'],
  batches: ['db', 'tenants', 'channels'],
  channels: [],
  queue: ['db'],
  delivery: ['db', 'channels', 'queue'],
};

const src = resolve('src');
const files = globSync('src/*/**/*.ts').map((file) => {
  const imports = [...readFileSync(file, 'utf8').matchAll(/from '(\.[^']+)'/g)].map((match) =>
    relative(src, resolve(dirname(file), match[1]!)),
  );
  return { file, folder: relative(src, file).split('/')[0]!, imports };
});

it('folders import only what they are allowed to', () => {
  expect(files.length).toBeGreaterThan(0);
  const violations = files.flatMap(({ file, folder, imports }) =>
    imports
      .filter((target) => target.includes('/'))
      .filter((target) => ![folder, ...allowed[folder]!].includes(target.split('/')[0]!))
      .map((target) => `${file} imports ${target}`),
  );
  expect(violations).toEqual([]);
});

it('only the wiring knows concrete queues and channels', () => {
  const violations = files
    .filter(({ file }) => !basename(file).endsWith('.module.ts'))
    .flatMap(({ file, imports }) =>
      imports.filter((t) => /(postgres|redis)-queue|(fake|email)-channel/.test(t)).map((t) => `${file} imports ${t}`),
    );
  expect(violations).toEqual([]);
});
