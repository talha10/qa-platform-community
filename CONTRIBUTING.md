# Contributing

Start with a small issue and a reproducible synthetic example. Review the [Apache-2.0 license](LICENSE), [NOTICE](NOTICE) and [third-party terms](THIRD_PARTY_NOTICES.md) before contributing. Follow the [code of conduct](CODE_OF_CONDUCT.md) and keep sensitive reports in the [private reporting process](SECURITY.md).

## Choose a starting point

Use **Issues → New issue** for an ordinary bug or feature when reports are enabled. The [bug form](.github/ISSUE_TEMPLATE/bug.yml) asks for the exact revision, environment, reproduction and expected outcome. The [feature form](.github/ISSUE_TEMPLATE/feature.yml) asks how to verify a change with local fixtures. Keep private security concerns out of issues and pull requests.

For a small first change, test the HTML analyzer with one and two canonical links. For browser work, verify where keyboard focus lands after closing the narrow-screen navigation menu. For documentation, repeat the installation using a new store and a disposable database and report the first missing prerequisite. For the local API suite, add a negative case for an unexpected collection variable or a nested folder. Assert that a rejected collection reaches neither endpoint. Check for an existing issue before starting.

## Make one observable improvement

1. Read [Architecture](ARCHITECTURE.md) and follow [Quickstart](QUICKSTART.md) in a separate working copy with Node.js 22.23.4 and pnpm 10.6.5.
2. Describe the expected result, what happened, fixture URL or synthetic input, versions and minimal steps. For visual issues, identify the viewport and browser. Avoid logs with local identities.
3. Add or amend a failing fixture assertion. Make the smallest relevant change.
4. Check the success, denial, empty and unavailable cases that can occur. For tenant-scoped changes, include a second organization and prove that its records and artifacts remain inaccessible.
5. Run the checks below. Record failures and skipped capabilities explicitly. Do not reclassify a failed assertion as optional or replace a deterministic check with model output.

```sh
pnpm build
pnpm typecheck
pnpm test
pnpm verify:local
```

The final command requires Docker, the Playwright browsers and the container probe image described in Quickstart. Use synthetic fixtures and keep mandatory external API costs at $0. Stop the foreground development stack first. A focused example after building is `pnpm --filter @qa/engines exec vitest run src/seo.test.ts`. For browser changes, add a Playwright flow under `apps/dashboard/tests` and use the isolated workspace helpers. Keep authentication, setup and cleanup inside the disposable verification workflow.

## Open a pull request

Use the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). Give reviewers a short example they can run without your environment. Document any test that could not run and why. Reviewers should reproduce the change independently and check the following before accepting it.

- State the user-visible outcome, fixture, test commands, exact results, limitations and rollback. Point out schema or API changes.
- Put validation and access checks on the server. Reuse typed contracts and adapters. Avoid command strings and arbitrary tool input.
- Keep the source diff small. Exclude screenshots with uncontrolled data, local exports, auth state, generated code, dependencies and secrets. Review the staged file list explicitly.
- For new dependencies, justify the need, check upstream maintenance and license terms, pin versions, regenerate the pnpm lockfile and update the [dependency inventory](docs/dependencies.csv), [advisory assessment](docs/ADVISORIES.md) and [notices](THIRD_PARTY_NOTICES.md).
- Submit only work you are authorized to contribute. Identify any adapted code or assets and their original notices. Do not import proprietary test cases, issue histories or design files.

See [the roadmap](ROADMAP.md) for work that would improve current users' ability to reproduce results.
