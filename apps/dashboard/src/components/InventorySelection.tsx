'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface DiscoveryInventory {
  id: string;
  run_id: string;
  frozen_at: string;
  pages: Array<{
    id: string;
    url: string;
    source: string;
    disposition: string;
    reason: string | null;
    status_code: number | null;
    depth: number;
  }>;
}

interface InventorySelectionProps {
  projectId: string;
  environmentId: string;
  inventoryId: string | null;
  selectedUrls: string[];
  maxPages: number;
  onChange: (inventoryId: string, urls: string[]) => void;
  onChooseFullSite: () => void;
}

export function InventorySelection({
  projectId, environmentId, inventoryId, selectedUrls, maxPages, onChange, onChooseFullSite,
}: InventorySelectionProps) {
  const [inventory, setInventory] = useState<DiscoveryInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!projectId || !environmentId) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const path = `/api/v1/projects/${projectId}/environments/${environmentId}/inventories/latest`;
    void apiFetch<{ inventory: DiscoveryInventory | null }>(path, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setInventory(result.inventory);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [projectId, environmentId, reload]);

  const selection = inventoryId === inventory?.id ? selectedUrls : [];
  const totalEligible = inventory?.pages.filter((page) => page.disposition === 'eligible').length ?? 0;

  return (
    <section aria-label="Discovered pages" className="space-y-3 rounded-lg border border-[var(--qa-border)] p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Discovered pages</h4>
        <button type="button" className="qa-btn-secondary" onClick={() => setReload((n) => n + 1)} disabled={loading || !environmentId}>
          Reload inventory
        </button>
      </div>
      {!projectId || !environmentId ? <p>Select a project and environment to view discovered pages.</p> :
        loading ? <p role="status">Loading discovery inventory…</p> :
        error ? <p role="alert">Could not load discovery inventory. {error}</p> :
        !inventory ? (
          <div className="space-y-2">
            <p>Run a Full Website or Sitemap audit in this environment to discover pages first.</p>
            <button type="button" className="qa-btn-secondary" onClick={onChooseFullSite}>Choose full website scope</button>
          </div>
        ) : (
          <>
            <p className="text-[var(--qa-muted)]">
              Run {inventory.run_id.slice(0, 8)} · {new Date(inventory.frozen_at).toLocaleString()} · {inventory.pages.length} discovered · {totalEligible} eligible
            </p>
            <p role="status">{selection.length} selected out of {maxPages} allowed. Choose at least one eligible page.</p>
            {inventoryId && selection.length === 0 && selectedUrls.length > 0 && (
              <p role="alert">A newer inventory is available. Select pages again to use it.</p>
            )}
            {selection.length > maxPages && <p role="alert">Deselect pages or increase Max Pages.</p>}
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-left">
                <thead><tr><th className="p-2">Select</th><th className="p-2">URL</th><th className="p-2">Source</th><th className="p-2">Disposition</th><th className="p-2">HTTP</th></tr></thead>
                <tbody className="divide-y divide-[var(--qa-border)]">
                  {inventory.pages.map((page) => {
                    const selected = selection.includes(page.url);
                    return (
                      <tr key={page.id}>
                        <td className="p-2">
                          <input
                            type="checkbox"
                            aria-label={`Select ${page.url}`}
                            checked={selected}
                            disabled={page.disposition !== 'eligible' || (!selected && selection.length >= maxPages)}
                            onChange={(event) => onChange(inventory.id, event.target.checked
                              ? [...selection, page.url]
                              : selection.filter((url) => url !== page.url))}
                          />
                        </td>
                        <td className="break-all p-2 font-mono">{page.url}</td>
                        <td className="p-2">{page.source.replaceAll('_', ' ')} · depth {page.depth}</td>
                        <td className="p-2">{page.disposition.replaceAll('_', ' ')}{page.reason && <div className="text-[var(--qa-muted)]">{page.reason}</div>}</td>
                        <td className="p-2">{page.status_code ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {inventory.pages.length === 0 && <p>No pages were recorded in this discovery inventory.</p>}
            </div>
          </>
        )}
    </section>
  );
}
