import type { PoolClient } from '@qa/db';

interface InventoryScope {
  orgId: string;
  projectId: string;
  environmentId: string;
}

export async function getLatestDiscoveryInventory(client: PoolClient, scope: InventoryScope) {
  const { rows: inventories } = await client.query<{ id: string; run_id: string; frozen_at: Date }>(
    `SELECT i.id, r.id AS run_id, i.frozen_at
       FROM inventories i
       JOIN runs r ON r.org_id = i.org_id AND r.inventory_id = i.id
       JOIN run_plans rp ON rp.org_id = r.org_id AND rp.id = r.run_plan_id
      WHERE i.org_id = $1 AND i.project_id = $2 AND i.environment_id = $3
        AND i.frozen_at IS NOT NULL AND rp.scope->>'mode' IN ('FULL_SITE','SITEMAP')
      ORDER BY i.frozen_at DESC, i.id DESC LIMIT 1`,
    [scope.orgId, scope.projectId, scope.environmentId],
  );
  const inventory = inventories[0];
  if (!inventory) return null;

  const { rows: pages } = await client.query<{
    id: string;
    url: string;
    source: string;
    disposition: string;
    reason: string | null;
    status_code: number | null;
    depth: number;
  }>(
    `SELECT id, requested_url AS url, discovery_source AS source, disposition, reason, status_code, depth
       FROM pages WHERE org_id = $1 AND inventory_id = $2 AND role_key = 'anonymous'
      ORDER BY depth, requested_url, id`,
    [scope.orgId, inventory.id],
  );
  return { ...inventory, pages };
}

export async function validateInventorySelection(
  client: PoolClient,
  input: InventoryScope & { inventoryId: string; urls: string[] },
): Promise<boolean> {
  if (input.urls.length === 0 || new Set(input.urls).size !== input.urls.length) return false;
  const { rows } = await client.query<{ matched: number }>(
    `SELECT COUNT(DISTINCT p.requested_url)::int AS matched
       FROM pages p
       JOIN inventories i ON i.org_id = p.org_id AND i.id = p.inventory_id
       JOIN runs r ON r.org_id = i.org_id AND r.inventory_id = i.id
       JOIN run_plans rp ON rp.org_id = r.org_id AND rp.id = r.run_plan_id
      WHERE i.org_id = $1 AND i.project_id = $2 AND i.environment_id = $3 AND i.id = $4
        AND i.frozen_at IS NOT NULL AND rp.scope->>'mode' IN ('FULL_SITE','SITEMAP')
        AND p.role_key = 'anonymous' AND p.disposition = 'eligible' AND p.requested_url = ANY($5::text[])`,
    [input.orgId, input.projectId, input.environmentId, input.inventoryId, input.urls],
  );
  return rows[0]?.matched === input.urls.length;
}
