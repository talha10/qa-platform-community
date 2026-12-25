import { describe, expect, it } from 'vitest';
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from './index.js';

describe('@qa/db crypto helpers', () => {
  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('StrongLocalPass!123');
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(verifyPassword('StrongLocalPass!123', hash)).toBe(true);
    expect(verifyPassword('WrongPass', hash)).toBe(false);
  });

  it('hashes opaque tokens deterministically', () => {
    const t = generateOpaqueToken(16);
    expect(t).toHaveLength(32);
    expect(hashToken(t)).toHaveLength(64);
    expect(hashToken(t)).toBe(hashToken(t));
  });
});
