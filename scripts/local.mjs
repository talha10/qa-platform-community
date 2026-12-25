import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createPool } from '../packages/db/dist/index.js';
import { prepareRole, seed } from './seed.mjs';

const action = process.argv[2];
if (!['setup','start','smoke','stop','verify'].includes(action)) throw new Error('Unknown local command');
const testing = action === 'verify';
const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);
const node = process.execPath;
const port = testing ? 15433 : 15432;
const token = () => randomBytes(32).toString('hex');
const fields = ['INSTANCE','POSTGRES_PASSWORD','APP_PASSWORD','SESSION_SECRET','LOGIN_PASSWORD','FIXTURE_PASSWORD'];
const fresh = () => Object.fromEntries(fields.map(field => [field, token()]));
const filename = '.data/local.env';
await mkdir('.data', { recursive: true, mode: 0o700 });
if (action === 'setup') {
  const values = Object.entries(fresh()).map(pair => pair.join('=')).join('\n')+'\n';
  try {
    await writeFile(filename, values, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
const config = testing ? fresh() : Object.fromEntries(
  (await readFile(filename, 'utf8')).trim().split(/\r?\n/).map(line => line.split('=')));
if (!fields.every(key => /^[a-f0-9]{64}$/.test(config[key]))) throw new Error('Missing or invalid generated configuration');
const id = config.INSTANCE.slice(0,16);
const project = (testing ? 'qace-test-' : 'qace-local-') + id;
const email = 'maintainer@example.test';
const url = (user, secret) => 'postgresql://' + user + ':' + secret + '@127.0.0.1:' + port + '/qa_community';
const migration = url('qa_migration', config.POSTGRES_PASSWORD);
const runtime = {
  DATABASE_URL: url('qa_app', config.APP_PASSWORD),
  API_PORT: '14000', API_HOST: '127.0.0.1',
  EVIDENCE_DIR: resolve('.data', project, 'evidence'),
  ALLOWED_LOCAL_ORIGINS: 'http://127.0.0.1:13100,http://localhost:13100',
};
const session = { SESSION_SECRET: config.SESSION_SECRET };
const fixture = { QA_FIXTURE_INPUT: config.FIXTURE_PASSWORD };
const runnerName = testing ? 'community-e2e' : 'community-runner';
const base = { NEXT_TELEMETRY_DISABLED: '1' };
for (const [key, value] of Object.entries(process.env)) {
  if (/^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|WINDIR|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LANG|SHELL|CI|PLAYWRIGHT_BROWSERS_PATH|XDG_RUNTIME_DIR)$/i.test(key)) base[key] = value;
}
const children = new Set();
let stopping = false;
let failure;
function launch(bin, args, env = {}, cwd = '.', background = false) {
  const child = spawn(bin, args, { cwd, env: { ...base, ...env }, shell: false, stdio: 'inherit', windowsHide: true });
  children.add(child);
  const done = new Promise((ok, fail) => {
    child.once('error', fail);
    child.once('exit', code => {
      children.delete(child);
      if ((code === 0 && !background) || stopping && background) ok();
      else fail(new Error('Local process ' + (bin === node ? args[0] : bin) + ' exited with ' + code));
    });
  });
  if (background) done.catch(error => { failure = error; });
  return done;
}
const compose = (...args) => launch('docker',
  ['compose', '--project-name', project, '-f', 'infra/compose.yml', ...args],
  { POSTGRES_PASSWORD: config.POSTGRES_PASSWORD, DB_PORT: String(port) });
async function unused(p) {
  const server = createServer();
  await new Promise((ok, fail) => {
    server.once('error', () => fail(new Error('Loopback port ' + p + ' is in use. Stop that service before proceeding.')));
    server.listen(p, '127.0.0.1', () => server.close(ok));
  });
}
async function waitFor(label, check, seconds = 60) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (failure) throw failure;
    if (stopping) throw new Error('Local start interrupted');
    if (await check()) return;
    await delay(400);
  }
  throw new Error(label + ' readiness timed out');
}
const ready = url => waitFor(url, async () => {
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2000) });
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
});
async function initialize() {
  await prepareRole(migration, config.APP_PASSWORD);
  await launch(node, ['packages/db/dist/migrate.js'], { DATABASE_MIGRATION_URL: migration });
  return seed(migration, { email, password: config.LOGIN_PASSWORD }, testing);
}
async function services() {
  launch(node, ['apps/api/dist/server.js'], { ...runtime, ...session }, '.', true);
  await ready('http://127.0.0.1:14000/health');
  const pool = createPool(migration);
  try {
    const since = (await pool.query('SELECT clock_timestamp() AS started')).rows[0].started;
    launch(node, ['apps/runner/dist/index.js'], { ...runtime, RUNNER_NAME: runnerName }, '.', true);
    launch(node, ['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','13300'], {}, 'apps/dashboard', true);
    await ready('http://127.0.0.1:13300/');
    await waitFor('Chromium runner', async () => {
      const rows = (await pool.query(`SELECT capabilities FROM runners
        WHERE name=$1 AND status='online' AND revoked_at IS NULL AND last_heartbeat_at >= $2`, [runnerName,since])).rows;
      return rows.some(row => row.capabilities.includes('playwright_chromium'));
    });
  } finally { await pool.end(); }
  const login = await fetch('http://127.0.0.1:14000/api/v1/auth/login', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: config.LOGIN_PASSWORD }),
  });
  if (!login.ok || !login.headers.get('set-cookie')?.startsWith('qa_ce_session=')) throw new Error('Local sign-in failed');
  await login.body?.cancel();
  console.log('Dashboard, API, fixture, Chromium runner and login ready at http://127.0.0.1:13300/');
}
async function integration() {
  const filters = ['db','domain','discovery','agent-runtime','api-testing','engines','orchestrator','api','runner'];
  const args = filters.flatMap(name => ['--filter', '@qa/' + name]);
  await launch(node, [process.env.npm_execpath,'-r','--workspace-concurrency=1', ...args,
    'exec','vitest','run','integration.test.ts','--no-file-parallelism'], { ...runtime, ...session, ...fixture, DATABASE_MIGRATION_URL: migration });
}
async function e2e(orgId) {
  // A second disposable tenant exercises real session changes with no shared findings.
  const otherPassword = token();
  const otherEmail = 'other-workspace@example.test';
  const otherOrgId = await seed(migration, { email: otherEmail, password: otherPassword }, true, true);
  await launch(node, ['node_modules/@playwright/test/cli.js','test','--workers=1','--reporter=list'], {
    QA_E2E_OTHER_ORG: otherOrgId, QA_E2E_OTHER_EMAIL: otherEmail, QA_E2E_OTHER_PASSWORD: otherPassword,
    ...fixture, QA_E2E_ORG_ID: orgId, QA_E2E_EMAIL: email, QA_E2E_PASSWORD: config.LOGIN_PASSWORD,
  }, 'apps/dashboard');
}
for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => {
  stopping = true;
  for (const child of children) child.kill();
});
async function run() {
  if (action === 'stop') return compose('stop');
  if (testing) await unused(port);
  if (action !== 'setup') for (const p of [13100, 13300, 14000]) await unused(p);
  try {
    await compose('up','-d','--wait');
    const orgId = action === 'setup' || testing ? await initialize() : null;
    if (action === 'setup') {
      console.log('Ready. Use maintainer@example.test and LOGIN_PASSWORD from .data/local.env. Keep that file private.');
      return;
    }
    launch(node, ['fixtures/test-site/dist/server.js'], { ...fixture, FIXTURE_PORT: '13100' }, '.', true);
    await ready('http://127.0.0.1:13100/products');
    if (testing) await integration();
    await services();
    if (testing) await e2e(orgId);
    if (action === 'start') while (!stopping && !failure) await delay(400);
    if (failure) throw failure;
  } finally {
    stopping = true;
    for (const child of children) child.kill();
    for (let i=0; children.size && i<50; i++) await delay(100);
    for (const child of children) child.kill('SIGKILL');
    if (testing) await compose('down','--volumes');
  }
}
await run();
