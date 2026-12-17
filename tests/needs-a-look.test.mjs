// Runs the "Needs a look" rules taken straight from the page. Numbers are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../site/portfolio.html', import.meta.url), 'utf8');
const code = page.slice(page.indexOf('const RULES={'), page.indexOf('// Averages and targets already fetched'));
const lookFor = new Function(code + 'return lookFor')();

const mix = (value, company = true, region = [70, 30, 0, 0]) =>
  ({ total: 1000, stocks: 100, region, top: [{ symbol: 'AAA', value, company }] });
const rules = (m, price, avg, target) => lookFor(m, { AAA: price }, { AAA: avg }, { AAA: target }).flags.map(f => f.rule);
const T = { mean: 100, high: 120, n: 5 };

test('one stock over 10% is flagged, a fund or exactly 10% is not', () => {
  assert.deepEqual(rules(mix(101), 50, 40, T), ['stock']);
  assert.deepEqual(rules(mix(100), 50, 40, T), []);
  assert.deepEqual(rules(mix(500, false), 50, 40, T), []);
});

test('international floor is 20% of stocks, and unsorted money is not guessed', () => {
  assert.deepEqual(rules(mix(50, true, [81, 19, 0, 0]), 50, 40, T), ['intl']);
  assert.deepEqual(rules(mix(50, true, [80, 15, 5, 0]), 50, 40, T), []);
  const unsure = lookFor(mix(50, true, [60, 10, 0, 30]), {}, {}, {});
  assert.deepEqual(unsure.flags, []);
  assert.equal(unsure.missed.intl, '30%');
});

test('a rule that is switched off stays quiet', () => {
  const off = new Function(code + 'RULES.off=["stock","avg"];return lookFor')();
  assert.deepEqual(off(mix(500), { AAA: 30 }, { AAA: 40 }, {}).flags, []);
});

test('below the 200-day average, with too little history named', () => {
  assert.deepEqual(rules(mix(50, false), 39, 40, T), ['avg']);
  assert.deepEqual(lookFor(mix(50, false), { AAA: 39 }, { AAA: null }, {}).missed.avg, ['AAA']);
});

test('oversold at 30 or below joins the flag a ticker has, or gets its own', () => {
  const at = (price, flow) => lookFor(mix(50, false), { AAA: price }, { AAA: 40 }, {}, { AAA: flow }).flags;
  assert.deepEqual(at(50, 31), []);
  assert.deepEqual(at(50, null), []);
  assert.deepEqual(at(50, 30).map(f => f.rule), ['flow']);
  const both = at(39, 12);
  assert.deepEqual(both.map(f => f.rule), ['avg']);
  assert.match(both[0].text, /Money flow 12 of 100 \(oversold\)/);
});

test('targets: nothing below average, a note at average, strong within 5% of the high', () => {
  const at = price => lookFor(mix(50), { AAA: price }, { AAA: 40 }, { AAA: T }).flags;
  assert.deepEqual(at(99), []);
  assert.equal(at(100)[0].strong, false);
  assert.equal(at(113.9)[0].strong, false);
  assert.equal(at(114)[0].strong, true);
  assert.equal(at(130)[0].strong, true);
  assert.deepEqual(rules(mix(50), 130, 40, { ...T, n: 2 }), []);
  assert.deepEqual(rules(mix(50, false), 130, 40, T), []);
});
