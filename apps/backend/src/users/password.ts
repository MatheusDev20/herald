import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const COST: ScryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, COST, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

// Unlike API keys, passwords can be guessed, so the hash is deliberately slow and salted.
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(password, salt)).toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split('.').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt!), hash!);
}
