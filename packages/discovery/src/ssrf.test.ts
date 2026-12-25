import { describe, expect, it } from 'vitest';
import { isPrivateOrReservedIp, validateTargetUrl } from './ssrf.js';

describe('@qa/discovery SSRF guard', () => {
  it('blocks private, loopback, metadata, and IPv4-mapped IPv6 addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
  });

  it('denies dangerous schemes and unapproved local targets', async () => {
    const policy = {
      allowedOrigins: ['http://127.0.0.1:13100'],
      allowPrivateTargets: false,
    };
    expect((await validateTargetUrl('file:///etc/passwd', policy)).ok).toBe(false);
    expect((await validateTargetUrl('javascript:alert(1)', policy)).ok).toBe(false);
    expect((await validateTargetUrl('http://127.0.0.1:13100/', policy)).ok).toBe(false);
  });

  it('allows local fixture only when explicitly allowlisted and private targets enabled', async () => {
    const policy = {
      allowedOrigins: ['http://127.0.0.1:13100'],
      allowPrivateTargets: true,
      allowedLocalOrigins: ['http://127.0.0.1:13100'],
    };
    const res = await validateTargetUrl('http://127.0.0.1:13100/about', policy);
    expect(res.ok).toBe(true);
  });
});
