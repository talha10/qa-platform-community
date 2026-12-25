# Architecture

The dashboard, API, local runner and synthetic storefront run on one machine with a dedicated PostgreSQL service. The dashboard is a client of the HTTP API. The worker shares database and evidence access with the API. This arrangement assumes a trusted workstation.

```mermaid
flowchart LR
  U["Developer browser"] --> UI["Next.js dashboard · 13300"]
  U -->|"cookie + HTTP"| A["Fastify API · 14000"]
  A -->|"tenant transaction"| D[("PostgreSQL · 15432")]
  W["Node runner"] -->|"lease, heartbeat, result"| D
  W -->|"limited session request"| A
  W --> E["Discovery and audit adapters"]
  E --> B["Playwright browsers and Lighthouse"]
  E -->|"bounded HTTP"| F["Synthetic fixture · 13100"]
  B --> F
  A --> S["Local functional and API adapters"]
  S --> F
  W -->|"artifacts"| K[("Local evidence directory")]
  A -->|"authorized reads"| K
  A --> R["Report projection and exports"]
  R --> U
```

Browser child processes run with the host user’s privileges. The container qualification test checks a separate restricted Node process. It gives no assurance about browser egress.

## How a website audit runs

```mermaid
sequenceDiagram
  actor Tester
  participant API
  participant DB as PostgreSQL
  participant Worker
  participant Site as Synthetic fixture
  Tester->>API: Sign in, choose project and environment
  Tester->>API: POST /api/v1/runs/preflight
  API->>DB: Read tenant scope, authorization and runner capabilities
  API-->>Tester: Blocking reasons or preflight token
  Tester->>API: POST /api/v1/runs with plan and token
  API->>DB: Validate again and enqueue work
  Worker->>DB: Lease discovery job
  Worker->>Site: Visit approved seed within budget
  Worker->>DB: Record inventory and audit jobs
  loop Selected page, engine and profile
    Worker->>Site: Run deterministic check
    Worker->>DB: Record metrics, findings and evidence references
  end
  Worker->>DB: Aggregate terminal result
  Tester->>API: Read report detail or request an export
  API-->>Tester: Authorized report projection
```

A successful request to start a run is not evidence of coverage. Check the final status, job outcomes, inventory, browser profiles and selected filters. A missing measurement is distinct from a zero value. A detected defect can be a successful execution of a check. A cancelled run can have incomplete coverage.

## Workspace map

| Path | Responsibility | Important boundary |
| --- | --- | --- |
| `apps/dashboard` | Project and environment selection, five-step builder, report tabs, specialist workspaces | User input and display only. The server decides access. |
| `apps/api` | Sessions, role checks, target authorization, preflight, report exports and local functional and API checks | Uses an instance-specific session secret. Keep generated credentials on the server. |
| `apps/runner` | Browser readiness, heartbeats, leases, discovery, page jobs, aggregation and cancellation | Needs database and artifact access. Receives no migration URL or session master key from the launcher. |
| `packages/contracts` and `domain` | Runtime schemas, permissions, local resource limits and the capability registry | UI labels do not independently qualify tools. |
| `packages/db` | PostgreSQL access, tenant transaction context, schema migrations | Setup uses a distinct privileged role. Runtime uses `qa_app` with no RLS bypass. |
| `packages/orchestrator` | Scheduling, lease handling, retries and job coordination | Reject stale or cancelled output. |
| `packages/discovery` | URL normalization, target and redirect checks, crawl modes and budgets | Application-level controls cannot replace enforced network isolation. |
| `packages/engines` | Health, links, SEO, axe, viewport, visual comparison, lab performance, passive observations and optional probes | An absent engine must be visible as unavailable. |
| `packages/evidence` and `reporting` | Local artifacts, redaction helpers, report assembly, JSON, CSV, Markdown, HTML and agent-oriented exports | Verify access on read. Exported content can still be sensitive. |
| `packages/agent-runtime` | Deterministic case generation, typed steps, Playwright execution and export, reviewed locator proposals and local secret helpers | Preserve assertion intent and keep keys outside browser code. |
| `packages/api-testing` | HTTP requests and assertions, OpenAPI and Postman import, read-only PostgreSQL checks | Request definitions are data. The fixed collection test accepts no scripts. |
| `packages/plugins-mcp` | Local Model Context Protocol (MCP) requests for scoped report access and retest previews | Require tenant authorization. Keep the default read-only boundary. |
| `fixtures/test-site` | Deliberate defects, loopback login roles, HTTP APIs and controllable responses | A test target only. |
| `scripts` and `infra/compose.yml` | Local launcher, generation of instance secrets, seed and pinned database | No hosted provisioning. |

## Trust and extension points

The API uses session cookies and checks organization membership and permissions. Setup seeds an organization owner. The application database role runs tenant transactions with row-level security (RLS) on the protected tables. Resource-level checks also belong on the server, including checks for job results, evidence and report exports. Scheduled work must respect the current target grant and runner eligibility. Keep the bundled synthetic site as the only test target.

Extend an engine through the shared contract, adapter registry, capability requirements, job routing and report projection. Add both a known-positive and a known-negative fixture. Keep the critical path local. An audit must remain reproducible without a remote worker, external service, provider credential or paid API.

The supported boundary and the evidence behind each engine are in the [engine matrix](docs/ENGINES.md).

## Local monitoring and reporting

The dashboard’s **Monitoring** view uses local uptime schedules. Schedule admission checks the target and runner, and the local monitor limit includes paused schedules. An active runner handles due checks. Keep the fixture available while the schedule is active.

`GET /api/v1/metrics/prometheus` requires `audit:read` and reports job states and eligible runners for the signed-in organization. The local MCP endpoint uses authenticated, read-only access by default. A retest request also requires a write opt-in, permission to start runs and explicit approval. Treat all returned reports as private.

## HTML and fixture boundaries

Discovery and SEO use htmlparser2, css-select and domutils. The runner reports the HTML parser capability separately from the checks that actually executed. Start with a fresh database and runner registration for this edition.

The [API collection test](packages/api-testing/src/api-testing.integration.test.ts) starts the real storefront on a temporary loopback port. Its [fixture helper](packages/api-testing/src/fixture-collection.ts) checks the entire input before dispatch, imports Postman v2.1 data, then requests `/api/health` and `/api/items` with no redirects. It checks health status, the exact service name and the items array length. It also rejects unexpected fields, scripts and off-scope requests. The helper is outside the product’s public API.
