import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtureServer } from './server.js';

describe('@qa/fixture-site', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it('serves expected truth routes and supports toggling fixMissingPage', async () => {
    const home = await fetch(`${baseUrl}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('Welcome to QA Fixture Site');

    const missingBefore = await fetch(`${baseUrl}/missing`);
    expect(missingBefore.status).toBe(404);

    await fetch(`${baseUrl}/__fixture/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fixMissingPage: true }),
    });

    const missingAfter = await fetch(`${baseUrl}/missing`);
    expect(missingAfter.status).toBe(200);
  });
});
