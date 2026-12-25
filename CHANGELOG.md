# Changelog

## Unreleased · v0.1.0-alpha

This first Community Edition snapshot targets trusted local fixture workflows.

### Included

- A local dashboard, API, runner and synthetic storefront with a guided audit builder and preflight.
- Bounded discovery, Playwright browser checks, SEO and links, axe accessibility, Lighthouse lab measurements, responsive layout and visual comparisons.
- Deterministic functional steps, API fixtures, read-only data checks, findings, retests and evidence-linked reports.
- An isolated local installer with generated instance credentials, separate development and verification databases, and a read-only GitHub Actions workflow.
- [Example report](examples/fixture-report.md), [dashboard screenshots](README.md) and [contributor guidance](CONTRIBUTING.md).

### Corrected during qualification

- Local capability records resolve versions at their consuming workspace. Package presence alone does not report successful live execution.
- Database startup checks TCP readiness before role provisioning.
- Replaced the incompatible selector stack with htmlparser2, css-select and domutils. Upgraded Lighthouse and Zod and removed the cross-major Tinypool, parse5 and FTP overrides.
- Replaced the collection script runner with a fixed script-free Postman v2.1 fixture. Tests check HTTP status, exact service identity and the length of the items array. Collection scripts and `pm.test` execution are unsupported.
- Kept local membership, target grants, deterministic functional checks, monitoring and scoped report access. Removed external provider routing, connector administration, native-device orchestration and platform-wide administration from this edition. Use a fresh database.
- Added API checks for denied load, active security and native suite requests. Availability checks alone cannot qualify execution.
- Corrected Linux handling of Windows SDK fixture paths and resolved generated Playwright imports relative to the test file. The cancellation test now checks the exact navigation label with or without its numeric badge.

### Still open

Review the [release notes](docs/RELEASE-v0.1.0-alpha.md), [advisory list](docs/ADVISORIES.md) and [roadmap](ROADMAP.md). The [Apache-2.0 license](LICENSE) and [NOTICE](NOTICE) apply to this edition. Check the [verification record](docs/VERIFICATION.md) for hosted CI status.
