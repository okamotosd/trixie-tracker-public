// The footer time: Pacific formatting and the Worker's /api/version answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/index.js';

const src = readFileSync(new URL('../site/theme.js', import.meta.url), 'utf8');
const fn = src.match(/function stamp[\s\S]*?\n(?=if\(typeof document)/)[0];
const { stamp } = new Function(fn + '\nreturn { stamp };')();

test('shows winter time as PST', () => {
  assert.equal(stamp('2026-12-16T21:08:00Z'), 'Site updated Dec 16, 2026 at 1:08 PM PST');
});
test('shows summer time as PDT', () => {
  assert.equal(stamp('2026-07-04T02:30:00Z'), 'Site updated Jul 3, 2026 at 7:30 PM PDT');
});
test('shows nothing for a bad time', () => assert.equal(stamp('nope'), ''));

const ask = env => worker.fetch(new Request('https://x.test/api/version'), env, null).then(r => r.json());
test('/api/version returns the deploy time', async () => {
  assert.deepEqual(await ask({ CF_VERSION_METADATA: { timestamp: '2026-12-16T21:08:00.000Z' } }), { deployed: '2026-12-16T21:08:00.000Z' });
});
test('/api/version reports an error when the binding is missing', async () => {
  assert.ok((await ask({})).error);
});
