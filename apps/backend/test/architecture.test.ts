import { globSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';

/** What each folder in src/ may import from the others. Root files wire things up, so they're exempt. */
const allowed: Record<string, string[]> = {
  tenants: ['db'],
  users: ['db', 'tenants'],
  'api-keys': ['tenants', 'users'],
  limits: ['batches', 'tenants', 'users'],
  messages: ['db', 'tenants', 'users', 'channels'],
  batches: ['db', 'tenants', 'channels'],
};

const src = resolve('src');
const files = globSync('src/*/**/*.ts').map((file) => {
  const source = readFileSync(file, 'utf8');
  const relatives = [...source.matchAll(/from '(\.[^']+)'/g)].map((match) =>
    relative(src, resolve(dirname(file), match[1]!)),
  );
  // db/... and channels are parts of the shared package.
  const shared = [...source.matchAll(/from '@herald\/shared\/(db|channels)/g)].map((match) => `${match[1]}/`);
  return { file, folder: relative(src, file).split('/')[0]!, imports: [...relatives, ...shared] };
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
