# QA Platform Community Edition

Run a website audit on your own machine, inspect what the browser found and give a developer or coding agent a reproducible report. The included storefront has deliberate defects, so you can verify the workflow without access to a private site or a paid AI service.

**v0.1.0-alpha** · [Apache-2.0](LICENSE) · Trusted local fixtures only. The bundled workflow has **$0 in mandatory external API costs** and needs no cloud account or model key.

[Quickstart](QUICKSTART.md) · [Architecture](ARCHITECTURE.md) · [Engine matrix](docs/ENGINES.md) · [Verification](docs/VERIFICATION.md) · [Security](SECURITY.md) · [Dependency review](docs/ADVISORIES.md)

![Website audit builder showing the selected synthetic project, loopback environment and five steps](docs/images/run-builder.png)

## Reproduce a known finding

Use a fresh directory with [Node.js 22.23.4](https://nodejs.org/en/download/archive/v22.23.4), pnpm 10.6.5 and a local Docker engine with Compose. See [Quickstart](QUICKSTART.md) for versions, ports, system libraries and troubleshooting.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @qa/dashboard exec playwright install chromium firefox webkit
pnpm build
pnpm setup:local
pnpm start
```

1. Open [the local dashboard](http://127.0.0.1:13300/). Sign in as `maintainer@example.test` using `LOGIN_PASSWORD` in the generated, ignored `.data/local.env`.
2. In **Website Audits**, select **Local Fixture Web App**, its local environment and **Exact URL**. Enter `http://127.0.0.1:13100/products`. Include accessibility, run preflight and start the audit.
3. In **Runs & Reports**, inspect **Accessibility**. The product image lacks alternative text. Look for `axe-image-alt`, the affected URL and the associated evidence.
4. Compare your result with the [reviewed JSON excerpt](examples/fixture-report.json) and [human-readable example](examples/fixture-report.md). A completed audit can contain critical findings.

Stop the app with Ctrl+C. Use `pnpm stop:db` to stop its database while retaining the local volume.

## What you can do

| Goal | Workflow |
| --- | --- |
| Understand coverage | Discover a bounded set of pages, inspect the inventory and distinguish attempted, excluded and failed work. |
| Diagnose a page | Combine browser health, SEO, broken links, axe, responsive overflow and Lighthouse lab results. Inspect the engine, URL and profile behind a finding. |
| Check a change | Exercise deterministic Playwright assertions, compare a reviewed visual baseline or rerun a specific finding. |
| Test an API | Import the [synthetic OpenAPI example](examples/storefront.openapi.json), issue a request and check the response. The integration suite checks read-only SQL and runs a fixed pair of GETs from a script-free Postman v2.1 collection. |
| Monitor the fixture | Schedule local uptime checks, then inspect the history while the runner and site are online. |
| Share a reproduction | Choose full or filtered export. Inspect the selected scope and redact sensitive evidence before sharing any JSON, HTML, CSV, Markdown or agent-oriented report. |

![Dashboard overview of synthetic runs, findings, a cancelled audit and the online local worker](docs/images/overview.png)

Both screenshots come from a disposable Playwright workspace. Its totals, dates, identifiers and intentional negative cases are test data. A new workspace starts with a single fixture project.

## Validate a change

Stop the foreground stack first. After building, run the following commands.

```sh
pnpm typecheck
pnpm test
docker pull node:22.23.4-bookworm@sha256:7702d8aa4d5910871692af4480eb3ba86f23047a6417a44d857d06c95d060d3f
pnpm verify:local
```

The last command provisions its own disposable database. [The verification record](docs/VERIFICATION.md) covers browser checks, operating systems and hosted CI status. Check [dependency findings and limits](docs/ADVISORIES.md) before installing changes. Keep untrusted code off machines that hold credentials.

## Limits and project status

Browsers run on the host. Use only the bundled fixture and trusted synthetic data. Mobile profiles exercise browser layouts. Native devices, model providers, external connectors, arbitrary collection scripts and hosted execution are outside this edition. The platform denies active security scans and load runs. See the [engine matrix](docs/ENGINES.md) for what a tool can do and what remains unqualified.

Review [contribution guidance](CONTRIBUTING.md), [agent instructions](AGENTS.md), [conduct](CODE_OF_CONDUCT.md), [roadmap](ROADMAP.md), [changelog](CHANGELOG.md) and [release notes](docs/RELEASE-v0.1.0-alpha.md).

## License

QA Platform Community Edition is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) and the [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and component terms.
