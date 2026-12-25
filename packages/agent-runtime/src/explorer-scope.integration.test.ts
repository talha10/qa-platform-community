import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { runBoundedExplorer } from './index.js';

it('enforces the granted path on seed, links, redirected navigation, and browser resources', async () => {
  const hits: string[] = [];
  const server = createServer((req,res) => {
    const path = req.url ?? '';
    hits.push(path);
    if (path === '/safe/jump') {
      res.writeHead(302,{ Location:'/private/redirect' });
      res.end();
      return;
    }
    res.writeHead(200,{'Content-Type': 'text/html'});
    res.end(path === '/safe' ? '<a href="/safe/child">Child</a><a href="/safely">Other</a>' +
      '<a href="/safe/jump">Jump</a><img src="/private/pixel"><iframe src="/private/frame"></iframe>' +
      '<script src="/safe/script"></script>' : '<h1>local</h1>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected local address');
    const origin = 'http://127.0.0.1:' + addr.port;
    const policy = {allowedOrigins:[origin], allowedLocalOrigins:[origin], allowPrivateTargets:true, allowedPathGroups:[['/safe']]};
    for (const path of ['/private', '/safely', '/safe/%2fprivate']) {
      const blocked = await runBoundedExplorer({ seedUrl: origin + path, egressPolicy: policy });
      expect(blocked).toEqual({states: [], terminationReason:'policy_blocked'});
    }
    expect(hits).toHaveLength(0);
    const graph = await runBoundedExplorer({seedUrl:origin + '/safe', egressPolicy:policy});
    expect(graph.states.map(s => s.url)).toEqual([origin+'/safe',origin+'/safe/child']);
    expect(hits).toContain('/safe/script');
    expect(hits).toContain('/safe/jump');
    expect(hits.every(path => path === '/safe' || path.startsWith('/safe/'))).toBe(true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 30000);
