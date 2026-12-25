# Community Edition engine matrix

The matrix describes the local synthetic site and the checks implemented for it. Use the [verification record](VERIFICATION.md) to identify which checks ran on each platform. A check can run successfully and find a defect. An available dependency, an installed CLI and a completed user workflow are different claims. Execution on a new machine depends on local preflight and the actual run report.

| Area | What is covered | Limit or pending work |
| --- | --- | --- |
| Discovery | Exact URL, home, sitemap, selected inventory, bounded full site, rendered links, robots and authentication fixtures | No guarantee of exhaustive discovery. The approved origin, paths, scope and budgets apply. |
| Playwright health | Successful and missing routes, HTTP failures, desktop profiles | The dashboard E2E suite uses Chromium. Selected adapter tests also use Firefox and WebKit. |
| SEO and broken links | Title, description, heading, language and known broken targets | Rule coverage only. No ranking prediction or search-provider data. |
| Accessibility | Local axe execution and `axe-image-alt` on `/products` | Automated findings do not establish accessibility conformance. |
| Responsive layout | Overflow on the mobile fixture and exclusion of an intentional scroll container | Viewport emulation. No physical-device claim. |
| Visual regression | Baseline creation, same-page match, changed page, reviewed dynamic mask and evidence | Renderer, fonts and OS can affect baselines. No automatic approval of changes. |
| Lighthouse | Actual Chromium lab run on `/about` with lab-tagged metrics | No field data, traffic simulation or performance guarantee. |
| Timing and network | Playwright/CDP-HAR adapter with timing and budget assertions | Distinct from Sitespeed.io. External Sitespeed execution remains unqualified. Treat all traces as sensitive. |
| Passive observations | Fixture response headers and cookie attributes | Scope excludes active tests, load generation and intrusive scanners. Tool probes may display availability. The platform denies active scanning, load and native suite dispatch even if tools are present. |
| Deterministic functional testing | Typed Playwright steps, assertions, known pass and fail flows, generated spec execution, fixture case editing | Preserve reviewed assertion intent. A proposed selector repair needs review. |
| API and SQL | HTTP assertions, synthetic OpenAPI import, a fixed script-free Postman v2.1 fixture and read-only PostgreSQL checks | Trusted definitions only. Collection scripts and `pm.test` are unsupported. The fixed collection runs in the integration suite. |
| Evidence and reports | Tenant checks, artifact references, report navigation, full or filtered exports, finding retest and cancellation | JSON, CSV, Markdown, HTML and coding-agent formats are implemented. The worked example uses JSON. A partial report must retain gaps. |
| Local reporting tools | Tenant-scoped MCP report access and retest previews | Keep the server local. No external client or connector qualification. |
| Local monitoring | In-workspace schedules and uptime checks for authorized fixture pages | Synthetic inputs only. Keep the runner and local services running. No hosted availability guarantee. |
| Mobile layouts | Phone and tablet viewport profiles in Playwright | No physical devices, native apps or device automation. |
| Isolation | A restricted Linux Node container is tested for user, root filesystem and network interfaces | The regular browser worker runs on the host. Untrusted browser jobs, hardened egress and multi-tenant hosting are pending. |

A coding-agent export is a document that a person can inspect before sharing. Generating it requires no model calls. Live AI, hosted execution and external integrations are outside this edition. See [Quickstart](../QUICKSTART.md), [security limits](../SECURITY.md) and [dependency review](ADVISORIES.md).
