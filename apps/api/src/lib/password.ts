import { hash, verify } from "@node-rs/argon2";

// Argon2id with the library defaults (OWASP-recommended baseline: m=19 MiB, t=2, p=1).
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burn the same CPU time as a real check when the email does not exist,
 * so response timing does not reveal which emails have accounts.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hash("dummy-password-for-timing-equalisation");
  await verifyPassword(await dummyHash, password);
  return false;
}
