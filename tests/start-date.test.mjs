// Comparing from a start date on My investments: the ticker starts with the account's value that day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../site/portfolio.html', import.meta.url), 'utf8');
const at = src.match(/function at\(dates,d\)[^\n]*/)[0];
const math = src.match(/\/\/ start-date math[\s\S]*?\/\/ end start-date math/)[0];
const { sameMoney, startAt } = new Function(at + math + '\nreturn { sameMoney, startAt };')();

// Made-up: a ticker that doubles from 100 to 200, with no dividends
const dates = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'];
const ix = { dates, tr: [100, 150, 150, 200] };
const you = [1000, 1600, 1700, 2500];
const putIn = [1000, 1000, 1500, 1500];

test('without a start date the ticker gets each deposit on its day', () => {
  // 10 units, then 500 / 150 = 3.333 more. The last day adds none.
  assert.deepEqual(sameMoney(dates, putIn, ix, you, 0), [1000, 1500, 2000, 2666.67]);
});

test('from a start date the whole account value goes in that day', () => {
  const i0 = startAt(dates, '2026-01-05');
  assert.equal(i0, 1);
  // Before the start the line is the account's own. 1600 buys 10.667 units at 150, then 500 more at 150.
  const out = sameMoney(dates, putIn, ix, you, i0);
  assert.equal(out[0], 1000);
  assert.equal(out[1], 1600);
  assert.equal(out[2], 2100);
  assert.equal(out[3], 2800);
});

test('a start date on a day with no price moves to the next day', () => {
  assert.equal(startAt(dates, '2026-01-03'), 1);
});

test('a start date on or before the first day changes nothing', () => {
  assert.equal(startAt(dates, '2026-01-02'), 0);
  assert.equal(startAt(dates, '2025-06-01'), 0);
  assert.equal(startAt(dates, ''), 0);
});

test('gives nothing when the ticker has no price by the start', () => {
  assert.equal(sameMoney(dates, putIn, { dates: ['2026-01-06'], tr: [10] }, you, 1), null);
});
