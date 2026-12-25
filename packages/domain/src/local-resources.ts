// Fixed local safety ceilings, shared by audit admission and local resource reservations.
export const LOCAL_RESOURCE_LIMITS = Object.freeze({
  concurrentJobs: 2,
  pagesPerScan: 50,
  scanRunsPerMonth: 100,
  pagesPerMonth: 2000,
  artifactStorageMb: 512,
  scheduledMonitors: 5,
});

export interface ResourceQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface ResourceQueryable {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<ResourceQueryResult<T>>;
}

export interface ResourcePoolClient extends ResourceQueryable {
  release(err?: Error | boolean): void;
}

export interface ResourcePool extends ResourceQueryable {
  connect(): Promise<ResourcePoolClient>;
}

export type LocalResourceKey = 'scanRunsPerMonth' | 'pagesPerMonth' | 'concurrentJobs';

export type ReserveResourceResult =
  | {
      ok: true;
      reservationId: string;
      limit: number;
      used: number;
      reserved: number;
    }
  | {
      ok: false;
      reason: string;
      limit: number;
      used: number;
      reserved: number;
    };

export type SettleResourceResult =
  | {
      ok: true;
      reservationId: string;
      resourceKey: string;
      amount: number;
    }
  | {
      ok: false;
      reason: string;
    };

export function getCurrentPeriodKey(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

async function runTenantTx<T>(
  pool: ResourcePool,
  orgId: string,
  userId: string | null,
  fn: (client: ResourcePoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId ?? '']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function reserveTenantResource(
  pool: ResourcePool,
  orgId: string,
  userId: string | null,
  resourceKey: LocalResourceKey | string,
  amount: number,
  runId?: string | null,
): Promise<ReserveResourceResult> {
  if (!Number.isInteger(amount) || amount <= 0) {
    return {
      ok: false,
      reason: `Invalid resource reservation amount: ${amount}`,
      limit: 0,
      used: 0,
      reserved: 0,
    };
  }

  const periodKey = getCurrentPeriodKey();

  return runTenantTx(pool, orgId, userId, async (client) => {
    // Serialize all resource operations for an organization with audit admission
    // even when no usage_counters or resource_reservations rows exist yet.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
      orgId,
      'audit-admission-v1',
    ]);

    if (!['scanRunsPerMonth', 'pagesPerMonth', 'concurrentJobs'].includes(resourceKey)) {
      return { ok: false, reason: 'Unknown local resource', limit: 0, used: 0, reserved: 0 };
    }
    const limit = LOCAL_RESOURCE_LIMITS[resourceKey as LocalResourceKey];

    const usageRes = await client.query<{ used_amount: string | number }>(
      `SELECT used_amount
       FROM usage_counters
       WHERE org_id = $1 AND period_key = $2 AND resource_key = $3
       FOR UPDATE`,
      [orgId, periodKey, resourceKey],
    );
    const used = usageRes.rows.length > 0 ? Number(usageRes.rows[0]!.used_amount) : 0;

    const reservedRes = await client.query<{ reserved: string | number }>(
      `SELECT COALESCE(SUM(amount), 0)::bigint AS reserved
       FROM resource_reservations
       WHERE org_id = $1
         AND resource_key = $2
         AND status = 'reserved'`,
      [orgId, resourceKey],
    );
    const reserved = Number(reservedRes.rows[0]?.reserved ?? 0);

    if (used + reserved + amount > limit) {
      return {
        ok: false,
        reason: `Resource exceeded for ${resourceKey}: limit=${limit}, used=${used}, reserved=${reserved}, requested=${amount}`,
        limit,
        used,
        reserved,
      };
    }

    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO resource_reservations (org_id, resource_key, amount, status, run_id)
       VALUES ($1, $2, $3, 'reserved', $4)
       RETURNING id`,
      [orgId, resourceKey, amount, runId ?? null],
    );

    return {
      ok: true,
      reservationId: insertRes.rows[0]!.id,
      limit,
      used,
      reserved: reserved + amount,
    };
  });
}

/**
 * Commits an active resource reservation and atomically increments usage_counters
 * for the current usage period.
 */
export async function commitResourceReservation(
  pool: ResourcePool,
  orgId: string,
  userId: string | null,
  reservationId: string,
): Promise<SettleResourceResult> {
  const periodKey = getCurrentPeriodKey();

  return runTenantTx(pool, orgId, userId, async (client) => {
    const updateRes = await client.query<{ resource_key: string; amount: number }>(
      `UPDATE resource_reservations
       SET status = 'committed', settled_at = NOW()
       WHERE id = $1 AND org_id = $2 AND status = 'reserved'
       RETURNING resource_key, amount`,
      [reservationId, orgId],
    );

    if (updateRes.rows.length === 0) {
      return {
        ok: false,
        reason: `Reservation ${reservationId} not found or already settled`,
      };
    }

    const { resource_key: resourceKey, amount } = updateRes.rows[0]!;

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
      orgId,
      'audit-admission-v1',
    ]);

    await client.query(
      `INSERT INTO usage_counters (org_id, period_key, resource_key, used_amount, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (org_id, period_key, resource_key)
       DO UPDATE SET
         used_amount = usage_counters.used_amount + EXCLUDED.used_amount,
         updated_at = NOW()`,
      [orgId, periodKey, resourceKey, amount],
    );

    return {
      ok: true,
      reservationId,
      resourceKey,
      amount,
    };
  });
}

/**
 * Releases an active resource reservation on failure, cancellation, or expiration
 * so unused reservations are not permanently consumed.
 */
export async function releaseResourceReservation(
  pool: ResourcePool,
  orgId: string,
  userId: string | null,
  reservationId: string,
): Promise<SettleResourceResult> {
  return runTenantTx(pool, orgId, userId, async (client) => {
    const updateRes = await client.query<{ resource_key: string; amount: number }>(
      `UPDATE resource_reservations
       SET status = 'released', settled_at = NOW()
       WHERE id = $1 AND org_id = $2 AND status = 'reserved'
       RETURNING resource_key, amount`,
      [reservationId, orgId],
    );

    if (updateRes.rows.length === 0) {
      return {
        ok: false,
        reason: `Reservation ${reservationId} not found or already settled`,
      };
    }

    const { resource_key: resourceKey, amount } = updateRes.rows[0]!;
    return {
      ok: true,
      reservationId,
      resourceKey,
      amount,
    };
  });
}
