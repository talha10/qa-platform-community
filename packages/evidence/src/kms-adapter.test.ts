import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  ExternalKmsUnconfiguredAdapter,
  LocalAesGcmKmsAdapter,
  createKeyManagementAdapter,
  describeKmsStatus,
  rotateKeyMetadata,
} from './kms-adapter.js';

describe('@qa/evidence kms-adapter', () => {
  const origMasterSecret = process.env.QA_MASTER_SECRET;
  const origProvider = process.env.QA_KMS_PROVIDER;

  afterEach(() => {
    if (origMasterSecret === undefined) delete process.env.QA_MASTER_SECRET;
    else process.env.QA_MASTER_SECRET = origMasterSecret;

    if (origProvider === undefined) delete process.env.QA_KMS_PROVIDER;
    else process.env.QA_KMS_PROVIDER = origProvider;
  });

  it('reports active local_aes_gcm status and round-trips encrypted payloads with AAD', () => {
    process.env.QA_MASTER_SECRET = randomBytes(32).toString('hex');
    const adapter = createKeyManagementAdapter({ keyId: 'tenant-master' });

    const status = describeKmsStatus(adapter);
    expect(status.provider).toBe('local_aes_gcm');
    expect(status.configured).toBe(true);
    expect(status.qualified).toBe(true);
    expect(status.keyId).toBe('tenant-master-v1');
    expect(status.keyVersion).toBe(1);
    expect(status.algorithm).toBe('aes-256-gcm');
    expect(status.rotationRequired).toBe(false);

    const envelope = adapter.encrypt('sensitive-session-token', 'org-123');
    expect(envelope.keyVersion).toBe(1);
    expect(envelope.algorithm).toBe('aes-256-gcm');

    const decrypted = adapter.decrypt(envelope, 'org-123');
    expect(decrypted.toString('utf8')).toBe('sensitive-session-token');

    // Wrong AAD must fail authentication
    expect(() => adapter.decrypt(envelope, 'org-999')).toThrow();
  });

  it('rotates key metadata and preserves decryption for prior key versions', () => {
    const adapter = new LocalAesGcmKmsAdapter({
      masterSecret: 'test-master-secret-at-least-16-chars',
      keyId: 'qa-key',
    });

    const v1Envelope = adapter.encrypt('secret-v1', 'org-1');
    const rotation = rotateKeyMetadata(adapter, 'scheduled-90d-rotation');

    expect(rotation.status).toBe('rotated');
    expect(rotation.provider).toBe('local_aes_gcm');
    expect(rotation.previousKeyId).toBe('qa-key-v1');
    expect(rotation.previousVersion).toBe(1);
    expect(rotation.newKeyId).toBe('qa-key-v2');
    expect(rotation.newVersion).toBe(2);
    expect(rotation.reason).toBe('scheduled-90d-rotation');

    const status = adapter.describeKmsStatus();
    expect(status.keyVersion).toBe(2);
    expect(status.keyId).toBe('qa-key-v2');
    expect(status.lastRotatedAt).toBe(rotation.rotatedAt);

    // Prior version envelope still decrypts using envelope.keyVersion
    expect(adapter.decrypt(v1Envelope, 'org-1').toString('utf8')).toBe('secret-v1');

    const v2Envelope = adapter.encrypt('secret-v2', 'org-1');
    expect(v2Envelope.keyVersion).toBe(2);
    expect(adapter.decrypt(v2Envelope, 'org-1').toString('utf8')).toBe('secret-v2');
  });

  it('reports configured: false and qualified: false when QA_MASTER_SECRET is missing', () => {
    delete process.env.QA_MASTER_SECRET;
    const adapter = new LocalAesGcmKmsAdapter({ masterSecret: '' });

    const status = adapter.describeKmsStatus();
    expect(status.provider).toBe('local_aes_gcm');
    expect(status.configured).toBe(false);
    expect(status.qualified).toBe(false);
    expect(status.keyId).toBeNull();
    expect(() => adapter.encrypt('payload')).toThrow(/not configured/i);
    expect(adapter.rotateKeyMetadata().status).toBe('unconfigured');
  });

  it('explicitly reports configured: false and qualified: false for external_kms_unconfigured', () => {
    const adapter = new ExternalKmsUnconfiguredAdapter();
    const status = adapter.describeKmsStatus();

    expect(status.provider).toBe('external_kms_unconfigured');
    expect(status.configured).toBe(false);
    expect(status.qualified).toBe(false);
    expect(status.keyId).toBeNull();
    expect(status.algorithm).toBeNull();

    const rotation = adapter.rotateKeyMetadata();
    expect(rotation.status).toBe('unconfigured');
    expect(rotation.provider).toBe('external_kms_unconfigured');

    expect(() => adapter.encrypt()).toThrow(/unconfigured/i);
    expect(() => adapter.decrypt()).toThrow(/unconfigured/i);

    process.env.QA_KMS_PROVIDER = 'external_kms';
    expect(describeKmsStatus().provider).toBe('external_kms_unconfigured');
  });

  it('flags rotationRequired when lastRotatedAt exceeds maxKeyAgeDays', () => {
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    const adapter = new LocalAesGcmKmsAdapter({
      masterSecret: 'another-valid-master-secret-value',
      lastRotatedAt: oldDate,
      maxKeyAgeDays: 90,
    });
    expect(adapter.describeKmsStatus().rotationRequired).toBe(true);
  });
});
