# Dependency review · 25 December 2026

The [npm bulk advisory endpoint](https://docs.npmjs.com/cli/v11/commands/npm-audit#bulk-advisory-endpoint) returned an empty object for 326 external package names covering **335 locked versions**. The query included development dependencies and optional packages for other operating systems. It sent public package names and versions only.

| Scope | Critical | High | Moderate | Low |
| --- | ---: | ---: | ---: | ---: |
| Complete pnpm lockfile | 0 | 0 | 0 | 0 |

There are no accepted advisory exceptions. This snapshot covers the npm dependency graph only. Browser downloads, OS libraries, Docker images and undisclosed issues require separate review. See [verification](VERIFICATION.md) and the [package inventory](dependencies.csv).

## How the collection test works

The [test helper](../packages/api-testing/src/fixture-collection.ts) accepts only two known Postman v2.1 GET definitions, uses the listening fixture's loopback port and calls the product's HTTP policy and importer. It checks the health status, exact service name and returned array length. The [integration suite](../packages/api-testing/src/api-testing.integration.test.ts) observes both requests and rejects changes to the entire collection before dispatch. Collection scripts, redirects, additional methods and user-provided URLs are out of scope. No general-purpose script runner is installed for this test.

## Rechecking a change

1. Install from a clean store with `pnpm install --frozen-lockfile --ignore-scripts`. Check that registry entries have SHA-512 integrity values and workspace links resolve within this repository.
2. Repeat the advisory check with all external package versions from `pnpm-lock.yaml`, including optional platform packages. A missing or failed response is inconclusive. Check the installed production tree separately with `pnpm list -r --prod --depth Infinity`.
3. Review the overrides in [package.json](../package.json). They constrain semver 7, the OpenTelemetry API and PostCSS. The PostCSS pin moves Next.js from 8.4.31 to 8.5.35. Recheck the production dashboard build and browser rendering before changing it.
4. Run the [full fixture suite](../QUICKSTART.md). Recheck notices and refresh the package inventory before release.
