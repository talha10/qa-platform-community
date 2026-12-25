# Security and responsible reporting

**Local alpha for trusted operators using synthetic fixtures.** Use an isolated workstation or disposable VM. Do not expose the ports to a LAN or the internet, use production secrets or customer data, or submit third-party targets. No version is certified for production.

## Report a concern privately

Use **Security → Report a vulnerability** if the repository has private vulnerability reporting enabled. If that control is absent, contact a maintainer privately through a verified project profile and request a secure channel before sending details. There is no dedicated project security mailbox. Do not open a public issue containing sensitive details.

Include the revision, affected component, impact, operating system and minimal synthetic reproduction. Remove cookies, tokens, URLs containing credentials, personal information, database content, private code, traces and screenshots. Avoid interacting with anyone else's environment. Maintainers should confirm scope privately, develop a regression fixture and coordinate disclosure after affected users have a safe upgrade path.

## Operating boundaries

- The launcher binds the web services and PostgreSQL port to IPv4 loopback. Use a separate browser profile. Browser cookies do not provide port isolation. Do not run unrelated, untrusted localhost services in that profile.
- Only the bundled test target is qualified. Target approvals, URL checks, budgets, tenant checks, a preflight token and application-level request filtering are layers of defense. They cannot guarantee containment of a hostile website. No claim is made that every redirect, browser subresource, DNS resolution or third-party adapter is contained.
- Browsers and local functional tasks execute on the host. The restricted container smoke test is separate. The runner has database access, filesystem access and local process privileges. Do not give it cloud credentials or a Docker socket inside a public-facing service.
- Only load trusted synthetic API definitions and data. Collection import is for request data. The separate regression fixture validates a fixed script-free Postman v2.1 collection, permits two GETs on an ephemeral loopback port and refuses redirects. The product uses its internal HTTP adapter. Do not submit scripts, external endpoints, real database connections or third-party credentials.
- Runtime data lives in the generated Compose volume, `.data/` and test output directories. Protect these with OS permissions and encrypted storage. Keep only what a test needs. Delete exported reports and test evidence after private review according to your retention requirements. There is no guarantee of automated erasure across backups, screenshots or exports.
- Treat raw evidence, session material, report exports and saved database settings as private. Redaction helpers have limited scope. An authorized export can still contain page text, IDs, sensitive URLs and screenshots. Review each field and pixel before sharing.
- Metrics and MCP report access are local and authenticated. Keep read-only access as the default. Review a retest’s exact scope before approving it. Pause fixture schedules when you no longer need them.
- Registration, native devices, hosted execution, active scans and load execution are outside this workflow. Do not treat a tool version, a UI control or a stored configuration as approval to run anything.

## Dependency review

Read the [dependency assessment](docs/ADVISORIES.md), [third-party notices](THIRD_PARTY_NOTICES.md) and [verification scope](docs/VERIFICATION.md) before use. A registry check only covers the versions and sources examined on the assessment date. Treat dependency installation and test execution as sensitive. Use the reviewed lockfile with lifecycle scripts disabled. Recheck advisories and licenses for every target platform, browser and container before distributing anything.

## Maintainer checklist

Require least-privilege workflow permissions and immutable action revisions. Use ephemeral hosted workers without secrets for contributions. Do not check out untrusted code with `pull_request_target`, publish test artifacts, run public changes on a private runner, or archive the working checkout wholesale. Keep a private reporting channel operational before opening contributions.
