# Roadmap

These are proposed milestones. They carry no promised dates.

## Before the first public alpha

- Recheck the [dependency assessment](docs/ADVISORIES.md) and [third-party notices](THIRD_PARTY_NOTICES.md) against the exact release snapshot. Repeat the cold install and fixture checks for any changed dependency graph.
- Verify the hosted Ubuntu job independently. Confirm that failed tests do not expose local paths, authentication state or raw artifacts publicly.
- Preserve the script-free collection test and its three assertions across two local GETs. Require a fresh review for any expansion of the accepted input.
- Verify a private reporting channel, review release settings and check the [license](LICENSE), [NOTICE](NOTICE) and third-party attributions against the final file list.

## Local workflow improvements

| Contribution | Evidence that would close it |
| --- | --- |
| More discovery fixtures | Exact expected inventories for pagination, canonical conflicts, robots rules and cancellation. |
| Accessibility coverage | A minimal defective form, a corrected form, an asserted rule ID and keyboard navigation checks. |
| Portable visual baselines | Documented fonts and viewport profiles, a known change, a stable control and reviewed masks. |
| Explain unavailable tools | One missing-browser example with identical reasons on the builder, runner and report surfaces. |
| Better report portability | Round-trip examples for filtered versus full exports and a test proving sensitive fields are absent. |
| Easier onboarding | A first-run troubleshooting table for missing Linux libraries, conflicting ports and a stopped Docker daemon, checked on clean systems. |

## Work requiring separate safety qualification

Untrusted browser work would require enforced network boundaries, per-job credentials, resource limits, revocation tests and demonstrable cleanup. Browser viewport emulation stays in scope. Native devices, live providers, hosted execution and external integrations are outside this local alpha.

The local fixture and report workflow must keep working with no paid provider.
