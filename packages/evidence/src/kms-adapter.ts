import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type KmsProviderId = 'local_aes_gcm' | 'external_kms_unconfigured';

export interface KmsStatus {
  provider: KmsProviderId;
  configured: boolean;
  qualified: boolean;
  keyId: string | null;
  keyVersion: number;
  algorithm: string | null;
  rotationRequired: boolean;
  lastRotatedAt: string | null;
  reason: string;
}

export interface KeyRotationMetadata {
  previousKeyId: string | null;
  previousVersion: number;
  newKeyId: string;
  newVersion: number;
  rotatedAt: string;
  provider: KmsProviderId;
  status: 'rotated' | 'unconfigured';
  reason?: string;
}

export interface EncryptedEnvelope {
  provider: KmsProviderId;
  keyId: string;
  keyVersion: number;
  algorithm: 'aes-256-gcm';
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
}

export interface KeyManagementAdapter {
  readonly provider: KmsProviderId;
  describeKmsStatus(): KmsStatus;
  rotateKeyMetadata(reason?: string): KeyRotationMetadata;
  encrypt(plaintext: Buffer | string, aad?: string): EncryptedEnvelope;
  decrypt(envelope: EncryptedEnvelope, aad?: string): Buffer;
}

export interface LocalAesGcmKmsOptions {
  masterSecret?: string;
  keyId?: string;
  keyVersion?: number;
  lastRotatedAt?: string | null;
  maxKeyAgeDays?: number;
}

const DEFAULT_MAX_KEY_AGE_DAYS = 90;
const MIN_SECRET_LENGTH = 16;

export class LocalAesGcmKmsAdapter implements KeyManagementAdapter {
  readonly provider = 'local_aes_gcm' as const;
  private readonly masterSecret: string;
  private readonly baseKeyId: string;
  private keyVersion: number;
  private lastRotatedAt: string | null;
  private readonly maxKeyAgeDays: number;

  constructor(options: LocalAesGcmKmsOptions = {}) {
    this.masterSecret = (
      options.masterSecret ??
      process.env.QA_MASTER_SECRET ??
      process.env.QA_KMS_MASTER_KEY ??
      ''
    ).trim();
    this.baseKeyId = (options.keyId ?? process.env.QA_KMS_KEY_ID ?? 'local-master').trim() || 'local-master';
    this.keyVersion = Math.max(1, Math.floor(options.keyVersion ?? 1));
    this.lastRotatedAt = options.lastRotatedAt ?? null;
    this.maxKeyAgeDays = Math.max(1, options.maxKeyAgeDays ?? DEFAULT_MAX_KEY_AGE_DAYS);
  }

  private get activeKeyId(): string {
    return `${this.baseKeyId}-v${this.keyVersion}`;
  }

  private isConfigured(): boolean {
    return this.masterSecret.length >= MIN_SECRET_LENGTH;
  }

  private isRotationRequired(): boolean {
    if (!this.lastRotatedAt) return false;
    const rotatedMs = Date.parse(this.lastRotatedAt);
    if (!Number.isFinite(rotatedMs)) return true;
    const ageMs = Date.now() - rotatedMs;
    return ageMs > this.maxKeyAgeDays * 24 * 60 * 60 * 1000;
  }

  private deriveKey(keyVersion: number): Buffer {
    if (!this.isConfigured()) {
      throw new Error(
        `Local KMS is not configured: QA_MASTER_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`,
      );
    }
    const derived = hkdfSync(
      'sha256',
      Buffer.from(this.masterSecret, 'utf8'),
      Buffer.from(this.baseKeyId, 'utf8'),
      Buffer.from(`qa-platform-kms-v${keyVersion}`, 'utf8'),
      32,
    );
    return Buffer.from(derived);
  }

  describeKmsStatus(): KmsStatus {
    const configured = this.isConfigured();
    if (!configured) {
      return {
        provider: this.provider,
        configured: false,
        qualified: false,
        keyId: null,
        keyVersion: 0,
        algorithm: null,
        rotationRequired: false,
        lastRotatedAt: this.lastRotatedAt,
        reason: `QA_MASTER_SECRET is missing or shorter than ${MIN_SECRET_LENGTH} characters`,
      };
    }

    return {
      provider: this.provider,
      configured: true,
      qualified: true,
      keyId: this.activeKeyId,
      keyVersion: this.keyVersion,
      algorithm: 'aes-256-gcm',
      rotationRequired: this.isRotationRequired(),
      lastRotatedAt: this.lastRotatedAt,
      reason: 'Local AES-256-GCM key management active via QA_MASTER_SECRET',
    };
  }

  rotateKeyMetadata(reason?: string): KeyRotationMetadata {
    if (!this.isConfigured()) {
      return {
        previousKeyId: null,
        previousVersion: 0,
        newKeyId: '',
        newVersion: 0,
        rotatedAt: new Date().toISOString(),
        provider: this.provider,
        status: 'unconfigured',
        reason: reason ?? 'Cannot rotate key metadata while QA_MASTER_SECRET is unconfigured',
      };
    }

    const previousKeyId = this.activeKeyId;
    const previousVersion = this.keyVersion;
    this.keyVersion += 1;
    const rotatedAt = new Date().toISOString();
    this.lastRotatedAt = rotatedAt;

    return {
      previousKeyId,
      previousVersion,
      newKeyId: this.activeKeyId,
      newVersion: this.keyVersion,
      rotatedAt,
      provider: this.provider,
      status: 'rotated',
      ...(reason ? { reason } : {}),
    };
  }

  encrypt(plaintext: Buffer | string, aad?: string): EncryptedEnvelope {
    const key = this.deriveKey(this.keyVersion);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    if (aad) {
      cipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    const input = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      provider: this.provider,
      keyId: this.activeKeyId,
      keyVersion: this.keyVersion,
      algorithm: 'aes-256-gcm',
      ivBase64: iv.toString('base64'),
      authTagBase64: authTag.toString('base64'),
      ciphertextBase64: ciphertext.toString('base64'),
    };
  }

  decrypt(envelope: EncryptedEnvelope, aad?: string): Buffer {
    if (envelope.provider !== this.provider) {
      throw new Error(`Envelope provider mismatch: expected ${this.provider}, got ${envelope.provider}`);
    }
    const key = this.deriveKey(envelope.keyVersion);
    const iv = Buffer.from(envelope.ivBase64, 'base64');
    const authTag = Buffer.from(envelope.authTagBase64, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');

    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    if (aad) {
      decipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

export class ExternalKmsUnconfiguredAdapter implements KeyManagementAdapter {
  readonly provider = 'external_kms_unconfigured' as const;

  describeKmsStatus(): KmsStatus {
    return {
      provider: this.provider,
      configured: false,
      qualified: false,
      keyId: null,
      keyVersion: 0,
      algorithm: null,
      rotationRequired: false,
      lastRotatedAt: null,
      reason: 'External cloud KMS is not configured; local-first mode active without paid cloud KMS',
    };
  }

  rotateKeyMetadata(reason?: string): KeyRotationMetadata {
    return {
      previousKeyId: null,
      previousVersion: 0,
      newKeyId: '',
      newVersion: 0,
      rotatedAt: new Date().toISOString(),
      provider: this.provider,
      status: 'unconfigured',
      reason: reason ?? 'External cloud KMS is unconfigured',
    };
  }

  encrypt(): EncryptedEnvelope {
    throw new Error('External cloud KMS is unconfigured (configured: false, qualified: false)');
  }

  decrypt(): Buffer {
    throw new Error('External cloud KMS is unconfigured (configured: false, qualified: false)');
  }
}

export interface CreateKmsAdapterOptions extends LocalAesGcmKmsOptions {
  provider?: KmsProviderId | 'external_kms';
}

export function createKeyManagementAdapter(options: CreateKmsAdapterOptions = {}): KeyManagementAdapter {
  const requested = options.provider ?? process.env.QA_KMS_PROVIDER;
  if (requested === 'external_kms_unconfigured' || requested === 'external_kms') {
    return new ExternalKmsUnconfiguredAdapter();
  }
  return new LocalAesGcmKmsAdapter(options);
}

export function describeKmsStatus(adapterOrOptions?: KeyManagementAdapter | CreateKmsAdapterOptions): KmsStatus {
  if (adapterOrOptions && 'describeKmsStatus' in adapterOrOptions) {
    return adapterOrOptions.describeKmsStatus();
  }
  return createKeyManagementAdapter(adapterOrOptions).describeKmsStatus();
}

export function rotateKeyMetadata(adapter: KeyManagementAdapter, reason?: string): KeyRotationMetadata {
  return adapter.rotateKeyMetadata(reason);
}
