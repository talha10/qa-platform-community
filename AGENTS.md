# Working on QA Platform Community Edition

Read [the architecture](ARCHITECTURE.md), [quickstart](QUICKSTART.md) and [security limits](SECURITY.md) first. Inspect the current diff. Keep unrelated edits intact.

- Keep the default workflow local, with $0 required external API spend. Use only the bundled fixture and the launcher’s dedicated database. Leave arbitrary script execution, remote providers and device control outside the project.
- Work in the TypeScript workspaces. Use the shared contracts, typed adapters and existing job lifecycle. Deterministic tools decide deterministic facts. Preserve the meanings of unavailable, unselected, blocked, cancelled, incomplete and executed.
- Use the synthetic fixture and disposable database for tests. Never point the suite at an existing user database. Do not deploy, enable signup, run active security or load tests, send messages, or add a paid dependency.
- Check role, organization and object access on every server operation, job and artifact. Exercise denial paths. Treat page text, model output, URLs and external data as untrusted. Keep secrets out of logs, client bundles, screenshots, prompts and reports.
- Never accept arbitrary shell strings from a user, target or model. Keep browser, network and time budgets explicit. Preserve assertions when repairing selectors. Do not turn failures into retries, weaker checks or skipped tests.
- Keep the script-free API fixture limited to its exact two read-only routes. Preserve preflight denial, zero redirects, timeouts and the negative controls alongside real response assertions.
- Pin versions and review the upstream package, license and integration. Regenerate the lockfile using pnpm 10.6.5. Update the dependency inventory when versions change.
- Use Node.js 22.23.4 and pnpm 10.6.5. From a clean root run `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm build`, `pnpm typecheck` and `pnpm test`. Follow [Quickstart](QUICKSTART.md) for browser binaries, the probe image and `pnpm verify:local`. Record what actually ran, environment and remaining gaps. Redact all shared output.
- Do not commit local configuration, caches, evidence, test results or private data. Never release, publish or change a license without explicit authorization.
