import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function deriveAesKey(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

export function encryptSecret(plaintext: string, masterSecret: string): string {
  const key = deriveAesKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `aes256gcm:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(stored: string, masterSecret: string): string {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'aes256gcm') {
    throw new Error('Invalid encrypted secret format');
  }
  const [, ivHex, tagHex, encHex] = parts;
  const key = deriveAesKey(masterSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex!, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex!, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex!, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}
