import { scrypt } from "scrypt-js";

const PASSWORD_ITERATIONS = 310000;
const PASSWORD_KEY_LENGTH = 32;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;

export function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PASSWORD_ITERATIONS },
    material,
    PASSWORD_KEY_LENGTH * 8
  );
  return `pbkdf2$${PASSWORD_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(derived))}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const [algorithm, iterationsValue, saltValue, hashValue, extra] = stored.split("$");
  if (algorithm === "scrypt") {
    if (saltValue === undefined || hashValue !== undefined || extra !== undefined) return false;
    try {
      const salt = base64ToBytes(iterationsValue);
      const expected = base64ToBytes(saltValue);
      if (salt.length !== 16 || expected.length !== SCRYPT_KEY_LENGTH) return false;
      const actual = await scrypt(
        new TextEncoder().encode(password),
        salt,
        SCRYPT_N,
        SCRYPT_R,
        SCRYPT_P,
        SCRYPT_KEY_LENGTH
      );
      let difference = 0;
      for (let index = 0; index < expected.length; index++) {
        difference |= expected[index] ^ actual[index];
      }
      return difference === 0;
    } catch {
      return false;
    }
  }

  const iterations = Number(iterationsValue);
  if (
    algorithm !== "pbkdf2" ||
    extra !== undefined ||
    !Number.isInteger(iterations) ||
    iterations < 100000 ||
    iterations > 1000000
  ) {
    return false;
  }

  try {
    const salt = base64ToBytes(saltValue);
    const expected = base64ToBytes(hashValue);
    if (salt.length !== 16 || expected.length !== PASSWORD_KEY_LENGTH) return false;
    const material = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const actual = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      material,
      expected.length * 8
    ));
    let difference = 0;
    for (let index = 0; index < expected.length; index++) {
      difference |= expected[index] ^ actual[index];
    }
    return difference === 0;
  } catch {
    return false;
  }
}

export async function tokenHash(token) {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(token))
  ));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32) {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
