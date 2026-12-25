# Third-party notices

This release contains project source and a lockfile. It contains no npm package tree, browser binaries, container layers, fonts copied from external sites, native application binaries or compiled dashboard bundle. Users install dependencies separately. The project license applies only to material the project has the right to license.

[The dependency inventory](docs/dependencies.csv) covers every one of the 335 lockfile package versions, with 33 direct name/version pairs. pnpm reported 232 pairs on Windows x64 and 238 on Debian Linux x64. They share 225 pairs. For the other 90 packages, the license field and integrity metadata were checked at the public npm registry without installing their binaries. Verify the actual package contents for any new target before redistributing it.

## Key components

| Purpose | Resolved components | License information |
| --- | --- | --- |
| Browser automation and E2E | Playwright and @playwright/test 1.66.0 | Apache-2.0. Installed browsers have independent terms. |
| Lab performance | Lighthouse 13.9.1 | Apache-2.0 |
| Accessibility | axe-core and @axe-core/playwright 4.14.1 | MPL-2.0 |
| HTML and images | htmlparser2 12.0.0, css-select 7.0.0, domutils 4.1.2, pixelmatch 8.0.0, pngjs 7.0.0 | MIT for htmlparser2 and pngjs, BSD-2-Clause for css-select and domutils, ISC for pixelmatch |
| Dashboard | Next.js 15.5.29, React and React DOM 19.3.1, Tailwind CSS 4.3.5 | MIT |
| Icons visible in the dashboard and sample images | lucide-react 0.475.0 | ISC and MIT for Feather-derived portions. See attribution below. |
| HTTP and schemas | Fastify 5.12.9, Zod 4.6.7, Ajv 8.20.0 | MIT |
| API collections and database | pg 8.23.1 | MIT |
| Tooling | TypeScript 5.9.3, Vitest 5.1.2, esbuild 0.28.2 | Apache-2.0 for TypeScript, MIT for Vitest and esbuild |
| External runtime | Node.js, pnpm, Docker Engine with Compose, PostgreSQL and browser binaries | Obtain from each distributor. Review [Node notices](https://github.com/nodejs/node/blob/main/LICENSE), [PostgreSQL terms](https://www.postgresql.org/about/licence/), [Docker terms](https://www.docker.com/legal/) and applicable browser licenses. |

Read the [dependency review](docs/ADVISORIES.md) and [Apache-2.0 license](LICENSE).

## Attribution and distribution review

- Lucide icons are copyright of the Lucide contributors, with Feather-derived portions credited to Cole Bemis. Retain [Lucide's full ISC and MIT notices](https://lucide.dev/license) when redistributing the relevant material. The local review also checks the exact installed license file.
- MPL-covered packages include axe and Lightning CSS. Preserve their file-level terms and make covered source available where required when distributing executable forms. See the [Mozilla MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/).
- Sharp packages vary by OS, including LGPL-3.0-or-later for Linux libvips binaries and Apache-2.0 AND LGPL-3.0-or-later for Windows x64. Check libvips and other native components, source availability, relinking and notices before distributing binaries or images. See [Sharp installation information](https://sharp.pixelplumbing.com/install/).
- Browser compatibility data in [caniuse-lite](https://github.com/browserslist/caniuse-lite) carries CC BY 4.0 terms. Preserve attribution and mark changes if distributing that data.
- Prebuilt applications, Docker images and bundled packages require a fresh inventory of embedded components, exact license texts, copyright and patent notices, required source offers, and any additional terms. This source-only inventory does not authorize those distributions.

## Lucide notice

Reproduced from the LICENSE file distributed with lucide-react 0.475.0.

    ISC License

    Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

    Permission to use, copy, modify, and/or distribute this software for any
    purpose with or without fee is hereby granted, provided that the above
    copyright notice and this permission notice appear in all copies.

    THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
    WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
    MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
    ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
    WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
    ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
    OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Feather attribution

[Upstream MIT notice](https://github.com/feathericons/feather/blob/v4.29.2/LICENSE) for Feather-derived icon portions.

    The MIT License (MIT)

    Copyright (c) 2013-2023 Cole Bemis

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
