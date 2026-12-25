'use client';

import React, { useState } from 'react';
import { apiFetch } from '@/lib/api';

type Membership = { name: string; email: string; role: string };
type Invitation = { email: string; role: string };

export function OrganizationView({ name, email, role }: Membership) {
  const [address, setAddress] = useState('');
  const [inviteRole, setInviteRole] = useState('qa_engineer');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Invitation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canInvite = role === 'org_owner' || role === 'org_admin';

  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canInvite || busy || !address.trim()) return;
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const { invitation } = await apiFetch<{ invitation: Invitation }>('/api/v1/tenant/invitations', {
        method: 'POST',
        body: JSON.stringify({ email: address.trim(), role: inviteRole }),
      });
      setCreated({ email: invitation.email, role: invitation.role });
      setAddress('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create an invitation.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="workspace-membership" className="space-y-5">
      <div className="qa-panel space-y-3 p-5">
        <h2 id="workspace-membership" className="text-lg font-semibold">Workspace membership</h2>
        <dl className="grid gap-4 text-sm md:grid-cols-3">
          <div><dt>Organization</dt><dd className="break-words font-semibold">{name}</dd></div>
          <div><dt>Signed in as</dt><dd className="break-all font-semibold">{email}</dd></div>
          <div><dt>Organization role</dt><dd className="font-semibold">{role}</dd></div>
        </dl>
      </div>
      {canInvite ? (
        <form className="qa-panel space-y-4 p-5" onSubmit={invite} aria-label="Invite a member">
          <h2 className="text-lg font-semibold">Invite a member</h2>
          <p className="text-sm">Invitations apply only to this organization. Saving an invitation does not send email.</p>
          <div className="grid items-end gap-4 md:grid-cols-[minmax(0,1fr)_auto_auto]">
            <label className="grid min-w-0 flex-1 gap-2 text-sm">
              Member email
              <input className="qa-input min-w-0" type="email" required value={address}
                onChange={(event) => setAddress(event.target.value)} />
            </label>
            <label className="grid gap-2 text-sm">
              Member role
              <select className="qa-input" value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}>
                <option value="viewer">Viewer</option>
                <option value="developer">Developer</option>
                <option value="qa_engineer">QA engineer</option>
                <option value="qa_manager">QA manager</option>
                <option value="org_admin">Organization administrator</option>
              </select>
            </label>
            <button className="qa-btn-primary" type="submit" disabled={busy || !address.trim()}>
              {busy ? 'Saving...' : 'Create invitation'}
            </button>
          </div>
          {created && <p role="status">Invitation created for {created.email} as {created.role}.</p>}
          {error && <p role="alert" className="text-[var(--qa-danger)]">{error}</p>}
        </form>
      ) : (
        <p className="text-sm">An organization owner or administrator can invite members.</p>
      )}
    </section>
  );
}
