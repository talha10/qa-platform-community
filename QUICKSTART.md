# Run your first fixture audit

This local alpha is for an isolated developer machine. Use synthetic data and the bundled loopback target. The first install downloads open-source packages, browser binaries and container images. The fixture needs no provider account or API key. Mandatory external API cost is $0.

## 1. Prepare a clean directory

Use the reviewed source tree with its own `pnpm-workspace.yaml`. Start with a clean directory and a new database. Do not reuse an older edition’s database, local settings or evidence directory. Open a terminal in its root. Put Node.js, pnpm 10.6.5 and Docker with Compose v2-compatible commands on PATH. Use [Node 22.23.4](https://nodejs.org/en/download/archive/v22.23.4) to match the Ubuntu workflow. The workspace engine range allows later Node 22 patches. Other Node majors are outside the tested range. Check the [verification record](docs/VERIFICATION.md) for what actually ran.

Docker must be running locally in Linux-container mode. The launcher requires Compose support for `up -d --wait` and a local Linux engine. Allow initial downloads of the digest-pinned PostgreSQL 17 Bookworm image and the separate Node probe image. No global PostgreSQL server is required. Leave the following TCP ports free. Do not use a remote Docker context.

| Loopback port | Service |
| --- | --- |
| 13100 | Synthetic website and JSON endpoints |
| 13300 | Next.js dashboard |
| 14000 | Fastify API |
| 15432 | Development PostgreSQL |
| 15433 | Disposable verification PostgreSQL |

On Ubuntu use `pnpm --filter @qa/dashboard exec playwright install --with-deps chromium firefox webkit` for the browser installation step. This also installs system libraries and needs elevated package-manager permissions as described in [Playwright’s CI guide](https://playwright.dev/docs/ci). The ordinary browser command below downloads binaries only.

```sh
node --version
pnpm --version
docker compose version
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @qa/dashboard exec playwright install chromium firefox webkit
pnpm build
pnpm setup:local
pnpm smoke:local
pnpm start
```

Browser installation is separate from the pnpm store. Do not use an existing signed-in profile. Scripts use the pinned pnpm package manager. The [frozen install](https://pnpm.io/10.x/cli/install) must leave the lockfile unchanged. A first build produces the workspace declarations and Next.js types used by other commands.

Setup generates `.data/local.env` once with random values, initializes a dedicated Compose volume, creates a restricted application role, runs the migrations and seeds a fixture organization. A repeat setup retains existing values. `.env.example` documents the generated fields. Do not copy it to `.env`. Do not substitute an existing database URL.

## 2. Inspect a known defect

1. Open [the dashboard](http://127.0.0.1:13300/) in a fresh browser profile. Use `127.0.0.1` consistently. Sign in as `maintainer@example.test` with the value of `LOGIN_PASSWORD` from the ignored `.data/local.env` file. This account owns the local fixture organization.
2. Open **Website Audits**. Select **Local Fixture Web App** and its **local-fixture** environment. Check that the base URL points at port 13100.
3. Choose **Exact URL**, enter `http://127.0.0.1:13100/products` and select accessibility and responsive checks. Include a mobile viewport for the overflow check. Leave protected sessions off for this public fixture page.
4. Advance to **Run Preflight Check**. If the runner is unavailable, check **Runners & Engines** and the terminal. Start the audit only after preflight enables the button.
5. In **Runs & Reports**, wait for the run to end. Open **Accessibility** and find `axe-image-alt`. Inspect the affected URL and open **Evidence**. The matching [sample excerpt](examples/fixture-report.json) came from a real JSON export. An intentional defect can produce a failed check even when the engine executed correctly.

For a second experiment, check `/about` with Lighthouse. Treat its numbers as laboratory measurements that vary with the machine. For an API example, import [the synthetic OpenAPI file](examples/storefront.openapi.json) into **API & Database** under the fixture project. Run `GET /api/health` and expect HTTP 200. For a functional check, create a suite in **Functional Tests**, add a case for `/about` and assert that the title contains `About`.

### Local sign-in details

| Sign-in surface | Local account | Generated field in `.data/local.env` |
| --- | --- | --- |
| Dashboard | `maintainer@example.test` | `LOGIN_PASSWORD` |
| Synthetic storefront member | `testuser` | `FIXTURE_PASSWORD` |
| Synthetic storefront read-only viewer | `testviewer` | `FIXTURE_PASSWORD` |

The storefront accounts are for protected fixture exercises only. The first accessibility audit needs only the dashboard sign-in. Never reuse these credentials elsewhere.

## 3. Stop, restart and test

Use Ctrl+C to stop the foreground stack. `pnpm stop:db` stops the associated development database and retains its volume. `pnpm start` restarts it. Keep `.data/local.env` private. It contains this installation’s volume identifier and keys for saved settings. Deleting it can make the existing data inaccessible.

With the foreground stack stopped, run the following from the root.

```sh
pnpm typecheck
pnpm test
docker pull node:22.23.4-bookworm@sha256:7702d8aa4d5910871692af4480eb3ba86f23047a6417a44d857d06c95d060d3f
pnpm verify:local
```

Verification creates a random test project on port 15433, runs database and engine integration tests, starts the services and runs the Playwright dashboard suite serially. The test workspace uses its own generated credentials. The launcher removes that project's container and volume in normal cleanup. Test artifacts and local evidence remain private on disk. Never attach the whole results directory to an issue.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| The launcher cannot import a workspace | Run `pnpm build` from the root and fix the first build error. |
| Port in use | Stop your own previous Community process or use another isolated machine. Leave unrelated services alone. |
| Docker is unreachable | Verify `docker info` and `docker compose version` for the current local engine. |
| Chromium runner timed out | Install the browser with this workspace's Playwright version under the account running the worker. Check Linux libraries and available memory. |
| Login denied | Check the host, the value in this copy's generated file and the database health response at [health](http://127.0.0.1:14000/health). Avoid sharing cookies, key files or terminal dumps. |
| Verification interrupted | Inspect the exact randomly named `qace-test-` project in Docker. Only remove a verified disposable project from your run. |

Only the bundled fixture is supported. Review the [security limits](SECURITY.md) and [dependency assessment](docs/ADVISORIES.md) before running checks.
