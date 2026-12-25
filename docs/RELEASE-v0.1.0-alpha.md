# QA Platform Community Edition v0.1.0-alpha

**Local alpha for trusted synthetic inputs** · [Apache-2.0](../LICENSE) · [NOTICE](../NOTICE)

## Try a complete audit

Start with [Quickstart](../QUICKSTART.md). In **Website Audits**, check the fixture’s `/products` page with accessibility enabled. Open **Runs & Reports** and locate `axe-image-alt`. Inspect the evidence and compare it with the [sample finding](../examples/fixture-report.md). This demonstrates how an audit can finish successfully while reporting a critical defect.

## Included workflows

- Discover pages within an approved scope and inspect coverage, browser health, SEO, links, axe findings, responsive layouts, visual differences and Lighthouse lab results.
- Exercise deterministic Playwright steps and assertions. Preserve the original test intent when reviewing a suggested locator change.
- Import a [synthetic OpenAPI definition](../examples/storefront.openapi.json), check a local HTTP response and inspect report exports. The integration suite also covers read-only PostgreSQL and a script-free Postman v2.1 fixture.
- Inspect findings by page and profile, request a retest and export a full or filtered report. Review evidence for sensitive content before sharing.

## Install and verify

Use a clean directory, Node.js 22.23.4, pnpm 10.6.5, a local Docker engine with Compose and Linux containers, and the workspace Playwright browsers. Use a fresh generated database. The fixture requires no cloud account and costs $0 in mandatory external APIs.

Consult the [verification record](VERIFICATION.md) for actual platform results, exclusions and hosted CI status. Review the [engine matrix](ENGINES.md), [dependency assessment](ADVISORIES.md) and [third-party notices](../THIRD_PARTY_NOTICES.md).

## Limits

Use only the bundled fixture. Browsers share the host. The restricted container check exercises a separate Node process. Collection scripts, live AI providers, external connectors, native devices, active security scanning, load execution and hosted environments are outside the supported workflow. Review the [security guidance](../SECURITY.md) before use.

Contributors can improve canonical-link checks, keyboard navigation, visual comparisons and installation diagnostics. See [the roadmap](../ROADMAP.md) and [contribution guide](../CONTRIBUTING.md).
