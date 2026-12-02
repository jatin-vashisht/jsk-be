import { hash, verify } from '@node-rs/argon2';

/** argon2id with the library's recommended defaults (memory-hard; ~50 ms per check). */
export function hashPassword(plain: string): Promise<string> {
  return hash(plain);
}

export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  try {
    return await verify(hashed, plain);
  } catch {
    return false;
  }
}

/** A real-looking hash to verify against when the user doesn't exist, so timing doesn't leak it. */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hash('not-a-real-password-just-for-timing');
  return dummy;
}
