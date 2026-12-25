import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

type Library = 'playwright' | 'pg';

function inspectLibrary(name: Library) {
  // pnpm can install a different version for each workspace. Resolve at the consumer.
  const owner = { playwright: 'agent-runtime', pg: 'db' }[name];
  const fromConsumer = createRequire(new URL('../../../packages/' + owner + '/package.json', import.meta.url));
  const { version } = fromConsumer(name + '/package.json');
  if (typeof version !== 'string' || !version.trim()) throw new Error('Missing version');
  const ready = name !== 'playwright' || existsSync(fromConsumer(name).chromium.executablePath());
  return { version, ready };
}

export function localDependencyProbe(name: Library, inspect = inspectLibrary) {
  try {
    const { version, ready } = inspect(name);
    return {
      installed: true,
      available: ready,
      version,
      qualification: ready ? 'protocol_tested' as const : 'implemented_pending_binary' as const,
      executableHealth: 'unverified' as const,
      lastVerificationResult: ready
        ? name + ' ' + version + ' installed. Fixture coverage only. No live execution check in this probe.'
        : 'Playwright installed. Chromium executable missing on the API host.',
    };
  } catch {
    return {
      installed: false, available: false, version: null, qualification: 'unavailable' as const,
      lastVerificationResult: 'Could not verify the installed ' + name + ' dependency.',
    };
  }
}
