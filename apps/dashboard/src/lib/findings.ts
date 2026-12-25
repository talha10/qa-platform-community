import { apiFetch } from './api';

export async function fetchFindingsList<T extends { id: string }>(
  filters: URLSearchParams,
  signal: AbortSignal,
  workspace: string,
): Promise<T[]> {
  const rows = new Map<string, T>();
  const params = new URLSearchParams(filters);
  for (;;) {
    const query = params.toString();
    const page = await apiFetch<{ findings: T[]; hasMore: boolean; workspace: string }>(
      '/api/v1/findings' + (query ? '?' + query : ''), { signal },
    );
    if (signal.aborted) throw new DOMException('Refresh cancelled', 'AbortError');
    if (page.workspace !== workspace) throw new Error('Workspace changed. Reload and sign in again.');
    for (const finding of page.findings) if (!rows.has(finding.id)) rows.set(finding.id, finding);
    if (!page.hasMore) return [...rows.values()];
    if (!page.findings.length) throw new Error('Incomplete findings list.');
    params.set('offset', String(Number(params.get('offset')) + page.findings.length));
  }
}
