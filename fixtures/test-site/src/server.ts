import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface FixtureState {
  fixMissingPage: boolean;
  fixProductsA11y: boolean;
  fixProductsOverflow: boolean;
  fixHomeMetaDescription: boolean;
}

export function createFixtureServer(initialState?: Partial<FixtureState>) {
  const state: FixtureState = {
    fixMissingPage: false,
    fixProductsA11y: false,
    fixProductsOverflow: false,
    fixHomeMetaDescription: false,
    ...initialState,
  };

  const sessions = new Map<string, { role: 'member' | 'viewer'; expiresAt: number }>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1:13100'}`);
    const path = reqUrl.pathname;
    if (path === '/cancel-fixture') {
      const delay = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><title>Cancellation fixture</title><h1>Cancellation fixture</h1></html>');
      }, 10000);
      res.once('close', () => clearTimeout(delay));
      return;
    }

    // Fixture control endpoint for automated retest verification
    if (path === '/__fixture/state' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const patch = JSON.parse(body || '{}') as Partial<FixtureState>;
          Object.assign(state, patch);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(state));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON' }));
        }
      });
      return;
    }

    if (path === '/__fixture/reset' && req.method === 'POST') {
      state.fixMissingPage = false;
      state.fixProductsA11y = false;
      state.fixProductsOverflow = false;
      state.fixHomeMetaDescription = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state));
      return;
    }

    // Phase 4: Controlled REST API fixture endpoints
    if (path === '/api/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'qa-fixture-api', timestamp: new Date().toISOString() }));
      return;
    }

    if (path === '/api/items' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          items: [
            { id: 1, name: 'Widget A', price: 19.99 },
            { id: 2, name: 'Widget B', price: 29.99 },
          ],
        }),
      );
      return;
    }

    if (path === '/api/echo' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            method: req.method,
            received: body ? (() => { try { return JSON.parse(body); } catch { return body; } })() : null,
          }),
        );
      });
      return;
    }

    if (path === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(
        [
          'User-agent: *',
          'Allow: /',
          'Disallow: /private-robots',
          `Sitemap: http://${req.headers.host ?? '127.0.0.1:13100'}/sitemap.xml`,
        ].join('\n'),
      );
      return;
    }

    if (path === '/sitemap.xml' || path === '/help-sitemap.xml') {
      const origin = `http://${req.headers.host ?? '127.0.0.1:13100'}`;
      const urls = path === '/help-sitemap.xml' ? ['/help'] : ['/', '/about', '/products', '/help', '/orphan'];
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
          .map((u) => `  <url><loc>${origin}${u}</loc></url>`)
          .join('\n')}\n</urlset>`,
      );
      return;
    }

    if (path === '/redirect-external') {
      res.writeHead(302, { Location: 'https://example.org/external-target' });
      res.end('Redirecting...');
      return;
    }

    if (path === '/private-robots') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><head><title>Private Robots</title></head><body><h1>Blocked by robots.txt</h1></body></html>');
      return;
    }

    if (path === '/server-error') {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><head><title>Server Error</title></head><body><h1>500 Internal Error</h1></body></html>');
      return;
    }

    if (path === '/missing') {
      if (state.fixMissingPage) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><head><title>Recovered Page</title><meta name="description" content="Fixed missing page"></head><body><h1>Page Restored</h1><p>This page is now fixed.</p></body></html>');
      } else {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><head><title>404 Not Found</title></head><body><h1>404 Not Found</h1></body></html>');
      }
      return;
    }

    if (path === '/login') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const params = new URLSearchParams(body);
          const role = params.get('username') === 'testuser' ? 'member' : params.get('username') === 'testviewer' ? 'viewer' : null;
          if (role && process.env.QA_FIXTURE_INPUT && params.get('password') === process.env.QA_FIXTURE_INPUT) {
            const sid = randomUUID();
            sessions.set(sid, { role, expiresAt: Date.now() + 15 * 60_000 });
            res.writeHead(302, {
              Location: '/account',
              'Set-Cookie': `qa_fixture_sid=${sid}; Path=/; HttpOnly`,
            });
            res.end();
          } else {
            res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<!doctype html><html lang="en"><head><title>Login Failed</title></head><body><h1>Invalid credentials</h1></body></html>');
          }
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><title>Login</title><meta name="description" content="Fixture login page"></head>
        <body>
          <h1>Sign In</h1>
          <form method="POST" action="/login">
            <label for="username">Username</label>
            <input id="username" name="username" type="text" required />
            <label for="password">Password</label>
            <input id="password" name="password" type="password" required />
            <button type="submit">Log in</button>
          </form>
        </body></html>`);
      return;
    }

    if (['/account', '/account/details', '/account/rendered', '/account/rendered/help'].includes(path)) {
      const cookie = req.headers.cookie ?? '';
      const match = /qa_fixture_sid=([^;]+)/.exec(cookie);
      const session = match ? sessions.get(match[1]!) : undefined;
      if (!session || session.expiresAt <= Date.now()) {
        res.writeHead(302, { Location: '/login' });
        res.end();
        return;
      }
      if (session.role === 'viewer' && path === '/account/details') {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>This route requires the fixture member role</h1>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const pages = {
        '/account': '<h1>Account Dashboard</h1><a href="/account/details">Account details</a>',
        '/account/details': '<h1>Account details</h1><img src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22%3E%3C/svg%3E"><script>document.querySelector("img").alt = "Decorative sample";</script>',
        '/account/rendered': '<h1>Rendered account</h1><div id="fixture-menu"></div><script>document.querySelector("#fixture-menu").innerHTML = \'<a href="/account/rendered/help">Rendered help</a>\';</script><script>document.querySelector("h1").textContent = "Unapproved script ran";</script>',
        '/account/rendered/help': '<h1>Rendered account help</h1>',
      } as const;
      res.end(`<!doctype html><html lang="en"><head><title>Account</title><meta name="description" content="Authenticated account"></head><body><main>${pages[path as keyof typeof pages]}<p data-testid="logged-in-user" data-role="${session.role}">Welcome, ${session.role === 'member' ? 'testuser' : 'testviewer'}</p></main></body></html>`);
      return;
    }

    if (path === '/') {
      const metaDesc = state.fixHomeMetaDescription
        ? '<meta name="description" content="Fixture home page description">'
        : '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Fixture Home</title>
          ${metaDesc}
        </head>
        <body>
          <header><nav>
            <a href="/about">About</a>
            <a href="/products">Products</a>
            <a href="/help">Help</a>
            <a href="/spa">SPA App</a>
            <a href="/login">Login</a>
            <a href="/account">Account</a>
          </nav></header>
          <main>
            <h1>Welcome to QA Fixture Site</h1>
            <p>Links for discovery and broken link tests:</p>
            <ul>
              <li><a href="/missing">Broken Page Link</a></li>
              <li><a href="/missing">Repeated Broken Link</a></li>
              <li><a href="/redirect-external">External Redirect</a></li>
              <li><a href="/private-robots">Disallowed by Robots</a></li>
              <li><a href="/trap?page=1">Pagination Trap</a></li>
            </ul>
            <div style="overflow-x: auto; max-width: 300px; border: 1px solid #ccc;" data-intentional-scroll="true">
              <div style="width: 800px;">Intentional horizontal scroll container</div>
            </div>
          </main>
        </body>
      </html>`);
      return;
    }

    if (path === '/about') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>About Us</title><meta name="description" content="About the fixture company" /></head>
        <body><main><h1>About</h1><p>Static about page.</p><a href="/">Home</a> <a href="/products">Products</a></main></body>
      </html>`);
      return;
    }

    if (path === '/products') {
      const imgTag = state.fixProductsA11y
        ? '<img src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22%3E%3C/svg%3E" alt="Product preview" width="100" height="100" />'
        : '<img src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22%3E%3C/svg%3E" width="100" height="100" />';
      const overflowDiv = state.fixProductsOverflow
        ? '<div style="max-width: 100%;">Responsive product banner</div>'
        : '<div style="width: 720px; background: #eee;">Fixed 720px wide element causing mobile overflow</div>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Products</title><meta name="description" content="Product catalog" /></head>
        <body>
          <main>
            <h1>Products</h1>
            ${imgTag}
            ${overflowDiv}
            <ul>
              <li><a href="/products/1">Product 1</a></li>
              <li><a href="/products/2">Product 2</a></li>
            </ul>
          </main>
        </body>
      </html>`);
      return;
    }

    if (path === '/products/1' || path === '/products/2') {
      const id = path.endsWith('1') ? '1' : '2';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Product ${id}</title>
          <meta name="description" content="Details for product ${id}" />
          <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Product ${id}"}</script>
        </head>
        <body><main><h1>Product ${id}</h1><a href="/products">Back to products</a></main></body>
      </html>`);
      return;
    }

    if (path === '/help') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Help Center</title><meta name="description" content="Help and FAQ" /></head>
        <body><main><h1>Help</h1><section id="faq"><h2>FAQ</h2></section><a href="#faq">Jump to FAQ</a></main></body>
      </html>`);
      return;
    }

    if (path === '/spa') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>SPA Shell</title><meta name="description" content="Client rendered SPA page" /></head>
        <body>
          <main><h1>SPA View</h1><div id="app">Loading...</div></main>
          <script>
            const app = document.getElementById('app');
            app.innerHTML = '<p>Rendered by JS</p><a href="/spa-sub">SPA Subpage</a>';
          </script>
        </body>
      </html>`);
      return;
    }

    if (path === '/spa-sub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>SPA Subpage</title><meta name="description" content="Discovered only via rendered JS" /></head>
        <body><main><h1>SPA Subpage</h1><a href="/spa">Back to SPA</a></main></body>
      </html>`);
      return;
    }

    if (path === '/orphan') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Orphan Page</title><meta name="description" content="Only in sitemap.xml" /></head>
        <body><main><h1>Orphan Page</h1><p>Not linked from any page, only in sitemap.</p></main></body>
      </html>`);
      return;
    }

    if (path === '/trap') {
      const pageNum = Number.parseInt(reqUrl.searchParams.get('page') ?? '1', 10) || 1;
      const next = pageNum < 500 ? `<a href="/trap?page=${pageNum + 1}">Next page ${pageNum + 1}</a>` : '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Trap Page ${pageNum}</title><meta name="description" content="Pagination trap ${pageNum}" /></head>
        <body><main><h1>Trap ${pageNum}</h1>${next}</main></body>
      </html>`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="en"><head><title>Not Found</title></head><body><h1>404</h1></body></html>');
  });

  return {
    server,
    state,
    start: (port = 13100, host = '127.0.0.1') =>
      new Promise<{ url: string; port: number }>((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address() as AddressInfo;
          resolve({ url: `http://${host}:${addr.port}`, port: addr.port });
        });
      }),
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// Run standalone if executed directly
const isMain = process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js');
if (isMain) {
  const port = Number(process.env.FIXTURE_PORT ?? 13100);
  const { start } = createFixtureServer();
  start(port).then(({ url }) => {
    console.log(`QA Fixture Test Site listening at ${url}`);
  });
}
