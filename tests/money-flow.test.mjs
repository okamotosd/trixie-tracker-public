// Money flow in the Worker: the formula, and when there is no reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
const pick = re => src.match(re)[0];
const moneyFlow = new Function(pick(/const round = .*;/) + pick(/function moneyFlow\(q\) \{[\s\S]*?\r?\n\}/) + pick(/function flowAt\(bars, i\) \{[\s\S]*?\r?\n\}/) + 'return moneyFlow;')();
const bars = (prices, volume = prices.map(() => 1)) => ({ high: prices, low: prices, close: prices, volume });
const rising = Array.from({ length: 15 }, (_, i) => 100 + i);

test('all rising days is 100, all falling days is 0', () => {
  assert.equal(moneyFlow(bars(rising)), 100);
  assert.equal(moneyFlow(bars([...rising].reverse())), 0);
});

test('weighs each day by price times volume', () => {
  // 13 flat days, then up to 100 on 3 shares ($300) and down to 50 on 2 shares ($100): 300 / 400
  assert.equal(moneyFlow(bars([...Array(13).fill(80), 100, 50], [...Array(13).fill(1), 3, 2])), 75);
});

test('skips a day with no price, and gives nothing when volume or history is missing', () => {
  assert.equal(moneyFlow(bars([...rising, null])), 100);
  assert.equal(moneyFlow(bars(rising.slice(1))), null);
  assert.equal(moneyFlow(bars(rising, rising.map(() => 0))), null);
});
