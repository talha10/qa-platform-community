'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '@/lib/api';

export interface RunBuilderAuthProfile {
  id: string;
  name: string;
  origin: string;
  approvedPages: string[];
  expiresAt: string;
  revokedAt?: string | null;
}

export function AuthProfilePicker({ projectId, environmentId, baseUrl, value, onChange }: {
  projectId: string;
  environmentId: string;
  baseUrl: string;
  value: string;
  onChange: (profile?: RunBuilderAuthProfile) => void;
}) {
  const [profiles, setProfiles] = useState<RunBuilderAuthProfile[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [adding, setAdding] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ profiles: RunBuilderAuthProfile[] }>(`/api/v1/auth-profiles?${new URLSearchParams({ projectId, environmentId })}`, { signal: controller.signal })
      .then((result) => setProfiles(result.profiles))
      .catch(() => { if (!controller.signal.aborted) setError('Could not load authentication profiles.'); });
    setOrigin(new URL(baseUrl).origin);
    return () => controller.abort();
  }, [projectId, environmentId, baseUrl]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const approvedPages = String(fields.get('pages')).split(/\r?\n/).map((part) => part.trim()).filter(Boolean);
    setPending(true);
    setError('');
    try {
      const { profile } = await apiFetch<{ profile: RunBuilderAuthProfile }>('/api/v1/auth-profiles', {
        method: 'POST', body: JSON.stringify({ projectId, environmentId, origin, approvedPages,
          name: fields.get('label'), verificationUrl: new URL(String(fields.get('verification')), origin).href,
          marker: fields.get('marker'), cookieName: fields.get('cookieName'), cookieValue: fields.get('cookieValue'),
          inlineScriptSha256: String(fields.get('inlineScriptSha256') ?? '').trim() || undefined,
          expiresAt: new Date(Date.now() + Number(fields.get('minutes')) * 60_000).toISOString(),
        }),
      });
      form.reset();
      setProfiles((old) => [profile, ...old]);
      setAdding(false);
      onChange(profile);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save authentication profile.');
    } finally {
      const cookie = form.elements.namedItem('cookieValue') as HTMLInputElement;
      cookie.value = '';
      setPending(false);
    }
  }

  async function rotate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const cookie = form.elements.namedItem('replacementCookie') as HTMLInputElement;
    setPending(true);
    setError('');
    try {
      const { profile } = await apiFetch<{ profile: RunBuilderAuthProfile }>(`/api/v1/auth-profiles/${fields.get('profileId')}/rotate`, {
        method: 'POST', body: JSON.stringify({ cookieValue: fields.get('replacementCookie'),
          expiresAt: new Date(Date.now() + Number(fields.get('replacementMinutes')) * 60_000).toISOString() }),
      });
      setProfiles((old) => old.map((item) => item.id === profile.id ? profile : item));
      if (profile.id === value) onChange(profile);
      setRotating(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not rotate the authentication session.');
    } finally {
      cookie.value = '';
      setPending(false);
    }
  }

  const current = profiles.find((profile) => profile.id === value);
  const active = (profile: RunBuilderAuthProfile) => !profile.revokedAt && Date.parse(profile.expiresAt) > Date.now();
  return <div className="space-y-2 rounded-lg border border-[var(--qa-border)] p-3 text-xs">
    <label className="block">Authentication profile
      <select className="qa-input mt-1 block w-full" value={current?.id ?? ''} onChange={(event) => onChange(profiles.find((profile) => profile.id === event.target.value))}>
        <option value="">Anonymous</option>
        {profiles.map((profile) => <option key={profile.id} value={profile.id} disabled={!active(profile)}>
          {profile.name}{profile.revokedAt ? ' · Revoked' : !active(profile) ? ' · Expired' : ''}
        </option>)}
      </select>
    </label>
    {current && <p>Expires <time dateTime={current.expiresAt}>{new Date(current.expiresAt).toLocaleString()}</time> · {current.approvedPages.join(', ')}</p>}
    <div className="flex flex-wrap gap-2">
      {origin.startsWith('http://127.0.0.1:') || origin.startsWith('https://127.0.0.1:') ?
        <button type="button" className="qa-btn-secondary" onClick={() => { setAdding(!adding); setRotating(false); }}>{adding ? 'Close profile form' : 'Add authentication profile'}</button>
        : <p>Protected read-only testing requires an approved loopback environment.</p>}
      {profiles.some((profile) => !profile.revokedAt) && <button type="button" className="qa-btn-secondary" disabled={pending}
        onClick={() => { setRotating(!rotating); setAdding(false); }}>{rotating ? 'Close rotation form' : 'Rotate authentication session'}</button>}
      {current && active(current) && <button type="button" className="qa-btn-secondary" disabled={pending} onClick={async () => {
        setPending(true);
        setError('');
        try {
          await apiFetch(`/api/v1/auth-profiles/${current.id}/revoke`, { method: 'POST' });
          setProfiles((old) => old.map((profile) => profile.id === current.id ? { ...profile, revokedAt: new Date().toISOString() } : profile));
          onChange();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : 'Could not revoke authentication profile.');
        } finally { setPending(false); }
      }}>Revoke selected profile</button>}
    </div>
    {adding && <form className="space-y-2" onSubmit={(event) => void save(event)} autoComplete="off">
      <p>Use a session issued to a dedicated test account. Enter the exact allowed GET pages, one per line.</p>
      <label className="block">Profile name<input className="qa-input block w-full" name="label" required minLength={2} maxLength={80} /></label>
      <label className="block">Approved pages<textarea className="qa-input block w-full" name="pages" required rows={2} placeholder="/account" /></label>
      <label className="block">Verification path<input className="qa-input block w-full" name="verification" required placeholder="/account" /></label>
      <label className="block">Logged-in marker selector<input className="qa-input block w-full" name="marker" required placeholder="[data-testid=logged-in-user]" /></label>
      <label className="block">Session cookie name<input className="qa-input block w-full" name="cookieName" required /></label>
      <label className="block">Session cookie value<input className="qa-input block w-full" name="cookieValue" type="password" autoComplete="new-password" required /></label>
      <label className="block">Approved inline script SHA-256 (Base64, optional)<input className="qa-input block w-full" name="inlineScriptSha256" maxLength={44} /></label>
      <label className="block">Session validity in minutes<input className="qa-input block" name="minutes" type="number" min={1} max={1440} defaultValue={60} required /></label>
      <button type="submit" className="qa-btn-primary" disabled={pending}>Save authentication profile</button>
    </form>}
    {rotating && <form className="space-y-2" onSubmit={(event) => void rotate(event)} autoComplete="off">
      <label className="block">Profile to rotate
        <select className="qa-input block w-full" name="profileId" defaultValue={value} required>
          <option value="">Select a profile</option>
          {profiles.filter((profile) => !profile.revokedAt).map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
      </label>
      <label className="block">Replacement session cookie<input className="qa-input block w-full" name="replacementCookie" type="password" autoComplete="new-password" required /></label>
      <label className="block">Replacement session validity in minutes<input className="qa-input block" name="replacementMinutes" type="number" min={1} max={1440} defaultValue={60} required /></label>
      <button type="submit" className="qa-btn-primary" disabled={pending}>Verify and rotate session</button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
