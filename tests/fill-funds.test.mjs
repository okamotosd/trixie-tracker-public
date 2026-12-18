// fillFunds_ and fillFundsNow: no ticker is skipped quietly. Fake Yahoo answers, a stand-in Sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeSheet } from './fake-sheet.mjs';

const stock = { price: { quoteType: 'EQUITY', longName: 'A Co', marketCap: { raw: 5e10 } }, summaryProfile: { country: 'United States' } };
const plain = x => JSON.parse(JSON.stringify(x));
const answers = { AAA: stock, BBB: { price: { quoteType: 'CRYPTOCURRENCY' } }, CCC: { price: { quoteType: 'ETF', shortName: 'No split fund' }, fundProfile: { categoryName: 'Target-Date 2050' } }, DDD: null };

function setup(tickers) {
  const s = fakeSheet();
  const key = s.post({ action: 'addAccount', name: 'Test IRA' }).key;
  // Put holdings straight in the Txns tab so no price lookup is needed
  tickers.forEach(t => s.tabs['Portfolio Txns'].push([key, '2026-12-01', 'Buy', t, 1, 100, '']));
  s.tabs['Portfolio Txns'].push([key, '2026-12-01', 'Deposit', '', '', 100 * tickers.length, '']);
  s.gs.yahooProfile_ = sym => answers[sym] ?? null;
  return s;
}

test('every ticker is tried, and each one that fails is named with a reason', () => {
  const s = setup(['AAA', 'BBB', 'CCC', 'DDD']);
  const res = s.gs.fillFundsNow();
  assert.deepEqual(plain(res.added), ['AAA']);
  assert.deepEqual(plain(res.skipped).map(x => x[0]).sort(), ['BBB', 'CCC', 'DDD']);
  assert.equal(res.left, 0);
  const log = s.logs.join('\n');
  assert.match(log, /could not fill BBB\. Yahoo calls this "CRYPTOCURRENCY"/);
  assert.match(log, /could not fill CCC\. Yahoo has no stock and bond split/);
  assert.match(log, /could not fill DDD\. Yahoo gave no answer/);
  const notes = s.tabs['Portfolio Notes'];
  assert.deepEqual(plain(notes).map(r => r[0]), ['Ticker', 'BBB', 'CCC', 'DDD']);
  assert.equal(s.tabs['Portfolio Funds'].at(-1)[0], 'AAA');
});

test('more than 10 new tickers are all filled, no cap', () => {
  const t = Array.from({ length: 14 }, (_, i) => 'T' + i);
  const s = setup(t);
  t.forEach(k => { answers[k] = stock; });
  const res = s.gs.fillFundsNow();
  assert.equal(res.added.length, 14);
  assert.equal(s.tabs['Portfolio Funds'].length, 15);
  assert.equal(s.tabs['Portfolio Notes'], undefined, 'no Notes tab when nothing is wrong');
  t.forEach(k => delete answers[k]);
});

test('when time runs out the rest are counted, logged and listed', () => {
  const s = setup(['AAA', 'BBB', 'CCC']);
  const res = s.gs.fillFunds_(s.gs.readPortfolio_().txns, -1);
  assert.equal(res.left, 3);
  assert.match(s.logs.join('\n'), /3 ticker\(s\) not tried yet/);
  assert.deepEqual(plain(s.tabs['Portfolio Notes']).map(r => r[0]), ['Ticker', 'AAA', 'BBB', 'CCC']);
});

test('the Notes tab is replaced each run and says all is filled once it is', () => {
  const s = setup(['BBB']);
  s.gs.fillFundsNow();
  assert.equal(s.tabs['Portfolio Notes'][1][0], 'BBB');
  s.tabs['Portfolio Funds'] = [['Ticker'], ['BBB']];   // she adds the row by hand
  s.gs.fillFundsNow();
  assert.equal(s.tabs['Portfolio Notes'].length, 2);
  assert.match(s.tabs['Portfolio Notes'][1][1], /Every held ticker has a row/);
});
