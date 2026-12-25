'use client';

import { useState } from 'react';
import { apiFetch } from '@/lib/api';

export function FunctionalCaseForm({ suiteId, onCreated }: { suiteId: string; onCreated: () => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [page, setPage] = useState('/');
  const [assertion, setAssertion] = useState('text_visible');
  const [expected, setExpected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return <form className="space-y-2 rounded-lg border border-[var(--qa-border)] p-3 text-sm" onSubmit={async (event) => {
    event.preventDefault();
    setError('');
    if (!/^\/(?![\\/])[^\\]*$/.test(page.trim())) {
      setError('Enter a path on the suite environment, such as /products.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/v1/test-suites/${suiteId}/cases`, {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), steps: [{ action: 'goto', target: page.trim() }],
          assertions: [{ type: assertion, expected: expected.trim() }] }),
      });
      setTitle('');
      setExpected('');
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the case.');
    } finally {
      setBusy(false);
    }
  }}>
    <h3 className="font-semibold">Create a page assertion</h3>
    <label className="block">Case title <input className="qa-input block w-full" value={title} required minLength={2} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label>
    <label className="block">Page path <input className="qa-input block w-full" value={page} required maxLength={2000} onChange={(event) => setPage(event.target.value)} /></label>
    <label className="block">Assertion <select className="qa-input block w-full" value={assertion} onChange={(event) => setAssertion(event.target.value)}>
      <option value="text_visible">Text is visible</option>
      <option value="title_contains">Title contains</option>
      <option value="url_contains">URL contains</option>
    </select></label>
    <label className="block">Expected value <input className="qa-input block w-full" value={expected} required maxLength={1000} onChange={(event) => setExpected(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button className="qa-btn-primary" disabled={busy || title.trim().length < 2 || !expected.trim()} type="submit">{busy ? 'Saving…' : 'Save case'}</button>
  </form>;
}
