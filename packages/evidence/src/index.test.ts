import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalEvidenceStore, redactHeaders, redactText, redactUrl } from './index.js';

describe('@qa/evidence', () => {
  it('redacts sensitive headers, URLs, and bearer tokens', () => {
    expect(redactHeaders({ Authorization: 'Bearer secret123', 'Content-Type': 'text/html' })).toEqual({
      Authorization: '[REDACTED]',
      'Content-Type': 'text/html',
    });
    expect(redactUrl('https://example.com/cb?token=abc&page=2')).toBe(
      'https://example.com/cb?token=%5BREDACTED%5D&page=2',
    );
    expect(redactText('Header: Bearer xyz.123.abc and api_key=secret99')).toBe(
      'Header: Bearer [REDACTED] and api_key=[REDACTED]',
    );
  });

  it('stores and retrieves artifacts with sha256 and blocks path traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qa-evidence-'));
    try {
      const store = new LocalEvidenceStore(dir);
      const saved = await store.put({
        orgId: 'org-1',
        runId: 'run-1',
        ext: 'json',
        mimeType: 'application/json',
        data: JSON.stringify({ ok: true }),
      });
      expect(saved.sha256).toHaveLength(64);
      const readBack = await store.get(saved.objectKey);
      expect(readBack.toString('utf8')).toBe('{"ok":true}');
      await expect(store.get('../../etc/passwd')).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
