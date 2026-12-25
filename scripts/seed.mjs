import { createPool, hashPassword, withTx } from '../packages/db/dist/index.js';

export async function prepareRole(url, password) {
  const pool = createPool(url);
  try {
    await withTx(pool, async (db) => {
      const { rows: [ctx] } = await db.query("SELECT current_database() AS db, current_user AS role");
      if (ctx.db !== 'qa_community' || ctx.role !== 'qa_migration') throw new Error('Unexpected database scope');
      const role = await db.query("SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname='qa_app'");
      if (role.rowCount === 0) {
        if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid generated credentials');
        await db.query("CREATE ROLE qa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '" + password + "'");
      } else if (Object.values(role.rows[0]).some(Boolean)) {
        throw new Error('Refusing a privileged application role');
      }
      await db.query(`
        GRANT CONNECT ON DATABASE qa_community TO qa_app;
        GRANT USAGE ON SCHEMA public TO qa_app;`);
    });
  } finally {
    await pool.end();
  }
}

export async function seed(url, credentials, testing, otherTestWorkspace = false) {
  if (otherTestWorkspace && !testing) throw new Error("Extra workspace requires a disposable verification database");
  const pool = createPool(url);
  try {
    return await withTx(pool, async (db) => {
      const slug = otherTestWorkspace ? 'community-e2e-other' : testing ? 'community-e2e' : 'community';
      const existing = await db.query('SELECT id FROM organizations WHERE slug=$1', [slug]);
      if (existing.rowCount) return existing.rows[0].id;
      const org = (await db.query('INSERT INTO organizations (name,slug) VALUES ($1,$2) RETURNING id',
        [otherTestWorkspace ? 'QA E2E Other' : testing ? 'QA E2E Community' : 'Community Lab', slug])).rows[0].id;
      const user = (await db.query(
        'INSERT INTO users (email,display_name,password_hash) VALUES ($1,$2,$3) RETURNING id',
        [credentials.email, 'Fixture Maintainer', hashPassword(credentials.password)],
      )).rows[0].id;
      await db.query("INSERT INTO memberships (org_id,user_id,role) VALUES ($1,$2,'org_owner')", [org,user]);
      const project = (await db.query(`INSERT INTO projects (org_id,name,type,description,tags,created_by)
        VALUES ($1,'Local Fixture Web App','web_app','Synthetic storefront','["fixture","local"]'::jsonb,$2) RETURNING id`, [org,user])).rows[0].id;
      const env = (await db.query(`INSERT INTO environments (org_id,project_id,name,kind,base_url,build_ref)
        VALUES ($1,$2,'local-fixture','local','http://127.0.0.1:13100','fixture-v1') RETURNING id`, [org,project])).rows[0].id;
      await db.query(`INSERT INTO target_authorizations
        (org_id,project_id,environment_id,allowed_origins,allowed_paths,allow_private_network,approved_by,notes)
        VALUES ($1,$2,$3,'["http://127.0.0.1:13100","http://localhost:13100"]'::jsonb,'["/"]'::jsonb,true,$4,'Synthetic loopback fixture')`,
        [org,project,env,user]);
      return org;
    });
  } finally {
    await pool.end();
  }
}
