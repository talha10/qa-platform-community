import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'proxy-authorization',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'api_key',
  'apikey',
  'secret',
  'password',
  'session',
  'sid',
  'code',
]);

export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    if (parsed.password) parsed.password = '[REDACTED]';
    if (parsed.username) parsed.username = '[REDACTED]';
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = Array.isArray(v) ? v.join(', ') : v;
    }
  }
  return out;
}

export function redactText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1[REDACTED]')
    .replace(/("(?:access[_-]?token|refresh[_-]?token|token|password|secret|api[_-]?key|authorization|cookie)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"[REDACTED]"')
    .replace(/((?:token|password|secret|api_key|apikey)=)[^&\s"']+/gi, '$1[REDACTED]');
}

export interface StoredArtifact {
  id: string;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
}

export class LocalEvidenceStore {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  private safePath(objectKey: string): string {
    const normalized = objectKey.replace(/\\/g, '/').replace(/^\/+/, '');
    if (normalized.includes('..') || normalized.includes('\0')) {
      throw new Error('Invalid artifact objectKey');
    }
    const target = resolve(this.baseDir, normalized);
    if (!target.startsWith(this.baseDir)) {
      throw new Error('Artifact path traversal blocked');
    }
    return target;
  }

  async put(params: {
    orgId: string;
    runId: string;
    ext: string;
    mimeType: string;
    data: Buffer | string;
  }): Promise<StoredArtifact> {
    const id = randomUUID();
    const safeExt = params.ext.replace(/[^a-zA-Z0-9.]/g, '').replace(/^\.+/, '');
    const objectKey = `${params.orgId}/${params.runId}/${id}${safeExt ? `.${safeExt}` : ''}`;
    const fullPath = this.safePath(objectKey);
    await mkdir(join(this.baseDir, params.orgId, params.runId), { recursive: true });
    const buf = typeof params.data === 'string' ? Buffer.from(params.data, 'utf8') : params.data;
    const sha256 = createHash('sha256').update(buf).digest('hex');
    await writeFile(fullPath, buf);
    return {
      id,
      objectKey,
      sha256,
      byteSize: buf.byteLength,
      mimeType: params.mimeType,
    };
  }

  async get(objectKey: string): Promise<Buffer> {
    const fullPath = this.safePath(objectKey);
    return readFile(fullPath);
  }

  async delete(objectKey: string): Promise<void> {
    const fullPath = this.safePath(objectKey);
    await unlink(fullPath).catch(() => undefined);
  }
}

export {
  ExternalKmsUnconfiguredAdapter,
  LocalAesGcmKmsAdapter,
  createKeyManagementAdapter,
  describeKmsStatus,
  rotateKeyMetadata,
  type CreateKmsAdapterOptions,
  type EncryptedEnvelope,
  type KeyManagementAdapter,
  type KeyRotationMetadata,
  type KmsProviderId,
  type KmsStatus,
  type LocalAesGcmKmsOptions,
} from './kms-adapter.js';
