import { readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { analyzeHtmlSeo } from './seo-analysis.js';

async function main() {
  const status = readFileSync('/proc/self/status', 'utf8');
  const isolated = process.getuid?.() === 65534 && process.getgid?.() === 65534 &&
    /^CapEff:\s*0+$/m.test(status) && /^NoNewPrivs:\s*1$/m.test(status) && /^Seccomp:\s*2$/m.test(status) &&
    Object.values(networkInterfaces()).flat().every((address) => address?.internal);
  if (!isolated) throw new Error('Sandbox boundary check failed.');
  try {
    writeFileSync('/.qa-readonly-check', '', { flag: 'wx' });
    throw new Error('Root filesystem is writable.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EROFS') throw error;
  }
  writeFileSync('/tmp/qa-job-check', '', { flag: 'wx' });
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 3 * 1024 * 1024) throw new Error('Sandbox input exceeded its limit.');
    chunks.push(chunk);
  }
  const { html, pageUrl, statusCode } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof html !== 'string' || typeof pageUrl !== 'string' || !Number.isInteger(statusCode)) throw new Error('Invalid sandbox input.');
  process.stdout.write(JSON.stringify({ isolated, analysis: analyzeHtmlSeo(html, pageUrl, statusCode) }));
}

main().catch(() => { process.exitCode = 1; });
