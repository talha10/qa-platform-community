# Fixture verification · 25 December 2026

These runs used clean copies of the Community source outside its development checkout. Each installation used Node.js 22.23.4, pnpm 10.6.5, an empty package store, the public npm registry, generated credentials and a fresh PostgreSQL 17 database. Neither needed access to a private workspace, an external AI service or a paid account. See [Quickstart](../QUICKSTART.md) for the host workflow.

| Check | Windows x64 | Debian 12 x64 |
| --- | --- | --- |
| Frozen install with lifecycle scripts disabled | 232 packages downloaded, 0 reused | 238 packages downloaded, 0 reused |
| Workspace builds and TypeScript checks | 15 of 15 each | 15 of 15 each |
| Unit, contract and fixture tests | 79 passed | 79 passed |
| Fresh database | 6 migrations applied | 6 migrations applied |
| Integration tests | 83 passed | 82 passed, Docker check excluded |
| Dashboard E2E in Chromium | 9 passed | 9 passed |

Migrations keep their original sequence numbers 001–004, 007 and 008. Use a new database. The [inventory](dependencies.csv) covers 335 locked versions including packages for other targets. The [advisory scan](ADVISORIES.md) found no npm exceptions.

## What the checks establish

- Setup, repeat setup, login smoke and `pnpm verify:local` ran on Windows with Linux containers and Docker Compose. The real container probe checked non-root execution as UID and GID 65534, a read-only root filesystem and loopback-only networking. The ordinary browsers ran outside that restricted probe.
- The Debian run used a Node Bookworm container and a loopback-only PostgreSQL sidecar. A separate harness ran the project's migrations, seed, services and test suites. It had no Docker socket. **Hosted Ubuntu 24.04 CI remains pending**, including the full Linux Compose launcher and the Docker check in the [workflow](../.github/workflows/verify.yml).
- Fresh downloads of Chromium 160.0.8195.19, Firefox 162.0 and WebKit 27.2 launched on both systems. Selected adapters ran on Firefox and WebKit. The dashboard suite used Chromium with one worker. The suite covers sign-in, targeted testing, protected pages, evidence, exports, cancellation, tenant invitations and responsive navigation.
- The fixture audit of `/products` ran browser health, SEO, link and accessibility checks. Both systems exported the [same sanitized finding](../examples/fixture-report.json). The missing image alternative is intentional. The screenshots show the synthetic history, including a cancellation and an error case.
- Integration coverage includes Lighthouse lab measurements, responsive overflow, visual differences, generated Playwright outcomes, script-free HTTP assertions, read-only SQL, tenant-scoped metrics, monitor eligibility, explorer path limits and suppression of late results.

Use the [engine matrix](ENGINES.md) and [security guidance](../SECURITY.md) to interpret these results. No external target, active security scan, workload test, native device or managed service was exercised.
