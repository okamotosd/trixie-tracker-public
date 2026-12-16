// The monthly trend check: the reading and the past record, both read from the Markets page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const math = src.match(/\/\/ trend math[\s\S]*?\/\/ end trend math/)[0];
const { trendCheck, trendBack } = new Function(math + '\nreturn { trendCheck, trendBack };')();

// One close on the 1st and 28th of each month
const series = (months, price) => {
  const out = { dates: [], values: [] };
  for (let m = 0; m < months; m++) {
    for (const day of ['01', '28']) {
      out.dates.push(`${2000 + Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}-${day}`);
      out.values.push(price(m));
    }
  }
  return out;
};
const none = { dates: [], values: [] };
const read = (s, today) => trendCheck(s.dates, s.values, today);

test('needs 10 finished months, and leaves out the month under way', () => {
  const s = series(10, m => 100 + m);
  assert.equal(read(s, '2000-10-15'), null);
  assert.equal(read(s, '2000-11-02').above, true);
});

test('says which side of the average, and since when', () => {
  const s = series(24, m => (m < 20 ? 100 + m : 50));
  const t = read(s, '2002-01-05');
  assert.equal(t.above, false);
  assert.equal(t.since, '2001-09-28');
  assert.equal(t.older, false);
  assert.ok(t.gap < 0);
});

test('a price that only rises is never sold, so the rule matches holding', () => {
  const s = series(200, m => 100 * 1.01 ** m);
  const b = trendBack(s, s, none, '2030-01-01');
  assert.equal(b.end[1], b.end[0]);
  assert.equal(b.trips, 0);
});

test('a price that only falls keeps the rule in cash', () => {
  const s = series(200, m => 1000 * 0.99 ** m);
  const b = trendBack(s, s, none, '2030-01-01');
  assert.equal(b.end[1], 1);
  assert.ok(b.end[0] < 0.5);
  assert.equal(b.stretches[0].ahead, 1);
});
