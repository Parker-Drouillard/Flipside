import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function keyBuf(hexKey: string): Buffer {
  const k = Buffer.from(hexKey, 'hex');
  if (k.length !== 32) throw new Error('SECRET_KEY must be 64 hex chars (32 bytes)');
  return k;
}

export function encryptSecret(plain: string, hexKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuf(hexKey), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

export function decryptSecret(encoded: string, hexKey: string): string {
  const buf = Buffer.from(encoded, 'base64');
  if (buf.length < 28) throw new Error('Invalid ciphertext: too short');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', keyBuf(hexKey), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function secretKey(): string {
  const k = process.env.SECRET_KEY;
  if (!k) throw new Error('SECRET_KEY env var is required');
  return k;
}
