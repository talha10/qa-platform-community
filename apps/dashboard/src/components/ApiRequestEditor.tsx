'use client';

import { useState, type FormEvent } from 'react';
import { apiFetch } from '@/lib/api';

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const defaultAssertions = [{ type: 'status_equals', target: '', expected: '200' }];

export function ApiRequestEditor({ collectionId, request, onSave, onClose }: {
  collectionId: string;
  request: Record<string, unknown> | null;
  onSave: (request: Record<string, unknown>) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const fields = new FormData(event.currentTarget);
    const parseField = (name: string) => {
      try { return JSON.parse(String(fields.get(name))); }
      catch { throw new Error(`${name} must contain valid JSON.`); }
    };
    setPending(true);
    try {
      const data = await apiFetch<{ request: Record<string, unknown> }>(request
        ? `/api/v1/api-requests/${request.id}` : `/api/v1/api-collections/${collectionId}/requests`, {
        method: request ? 'PUT' : 'POST', body: JSON.stringify({ name: fields.get('name'), pathOrUrl: fields.get('path'), method: fields.get('method'),
          headers: parseField('Headers'), queryParams: parseField('Query parameters'), body: parseField('Request body'),
          assertions: parseField('Response assertions'), allowStateChange: false }),
      });
      onSave(data.request);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this API request.');
    } finally { setPending(false); }
  }

  const jsonFields = [
    ['Headers', request?.headers ?? {}], ['Query parameters', request?.query_params ?? {}],
    ['Request body', request?.body ?? null], ['Response assertions', request?.assertions ?? defaultAssertions],
  ] as const;
  return <form aria-label="API request editor" className="space-y-2 rounded border border-slate-800 p-3 text-xs" onSubmit={(event) => void save(event)}>
    <label className="block">Request name<input className="qa-input block w-full" name="name" maxLength={120} defaultValue={String(request?.name ?? '')} required /></label>
    <label className="block">Method<select className="qa-input block" name="method" defaultValue={String(request?.method ?? 'GET')}>
      {methods.map((method) => <option key={method}>{method}</option>)}
    </select></label>
    <label className="block">Request path or URL<input className="qa-input block w-full" name="path" maxLength={2048} defaultValue={String(request?.path_or_url ?? '')} required /></label>
    {jsonFields.map(([name, value]) => <label className="block" key={name}>{name} (JSON)
      <textarea className="qa-input block w-full font-mono" name={name} rows={name === 'Response assertions' ? 5 : 2} defaultValue={JSON.stringify(value, null, 2)} required />
    </label>)}
    <p>Use non-secret values. State-changing requests require separate authorization.</p>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="qa-btn-primary" disabled={pending}>Save API request</button>
      <button type="button" className="qa-btn-secondary" disabled={pending} onClick={onClose}>Close editor</button>
    </div>
  </form>;
}
