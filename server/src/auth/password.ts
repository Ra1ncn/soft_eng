import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

const memory = 19_456;
const passes = 2;
const parallelism = 1;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2("argon2id", { message: password, nonce: salt, memory, passes, parallelism, tagLength: 32 }, (error, value) => {
      if (error) reject(error);
      else resolve(value);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return ["", "argon2id", "v=19", `m=${memory},t=${passes},p=${parallelism}`, salt.toString("base64url"), hash.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, encoded: string | null): Promise<boolean> {
  const parts = encoded?.split("$");
  const valid = parts?.length === 6 && parts[1] === "argon2id" && parts[2] === "v=19"
    && parts[3] === `m=${memory},t=${passes},p=${parallelism}`
    && /^[\w-]{22}$/.test(parts[4]!) && /^[\w-]{43}$/.test(parts[5]!);
  // Perform the same hash work even when the email is unknown or not enabled.
  const salt = valid ? Buffer.from(parts[4]!, "base64url") : Buffer.alloc(16);
  const actual = await derive(password, salt);
  return !!valid && timingSafeEqual(actual, Buffer.from(parts[5]!, "base64url"));
}
