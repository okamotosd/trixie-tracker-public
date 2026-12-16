// Runs Code.gs against a stand-in Sheet, starting empty. Prices are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeSheet } from './fake-sheet.mjs';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.02, `${msg}: got ${a}, expected ${b}`);

test('an empty Sheet opens with nothing in it instead of an error', () => {
  const s = fakeSheet();
  const p = s.post({ action: 'portfolio' }).portfolio;
  assert.equal(p.empty, true);
  assert.deepEqual(p.accts, []);
});

test('add an account, then holdings and cash you already have', () => {
  const s = fakeSheet();
  assert.equal(s.post({ action: 'addAccount', name: '123456789' }).error, 'Use a nickname, not an account number.');
  const key = s.post({ action: 'addAccount', name: 'Old IRA', color: '#35a853' }).key;
  assert.equal(s.post({ action: 'addAccount', name: 'old ira' }).error, 'There is already an account with that name.');
  assert.equal(s.post({ action: 'portfolio' }).portfolio.accts.length, 1);

  const add = txn => s.post({ action: 'addTxn', txn: { account: key, type: 'Owned', ...txn } });
  assert.deepEqual(add({ symbol: 'AAA', shares: 10, price: 60 }), { ok: true, warning: '' });
  assert.deepEqual(add({ symbol: 'VOO', shares: 2 }), { ok: true, warning: '' });
  assert.deepEqual(add({ symbol: '', amount: 500 }), { ok: true, warning: '' });
  assert.match(add({ symbol: 'NOPE', shares: 1 }).error, /No price found/);

  const p = s.post({ action: 'portfolio', fresh: true }).portfolio, a = p.accounts[key];
  const value = 10 * s.close('AAA') + 2 * s.close('VOO') + 500;
  near(a.value, value, 'value is what it is worth now');
  near(a.net, value, 'the comparison starts with the same money');
  near(a.diff, 0, 'so nothing is ahead or behind on day one');
  assert.equal(a.xirr, null);
  assert.equal(a.started.only, true);
  near(a.started.paid, 600, 'paid');
  near(a.started.paidValue, 10 * s.close('AAA'), 'value of what had a price paid');
  assert.deepEqual(a.started.missing, ['VOO']);
  assert.equal(a.cash, 500);
  near(Object.values(a.gap.holdings).reduce((x, y) => x + y, 0) + a.gap.cash, 0, 'parts');

  // Undo takes off the last one only
  assert.equal(s.post({ action: 'undoTxn' }).ok, true);
  near(s.post({ action: 'portfolio', fresh: true }).portfolio.accounts[key].value, value - 500, 'after undo');
});

test('an old purchase gets prices back to its date', () => {
  const s = fakeSheet();
  const key = s.post({ action: 'addAccount', name: 'Brokerage' }).key;
  const add = txn => s.post({ action: 'addTxn', txn: { account: key, ...txn } });
  add({ type: 'Owned', symbol: 'AAA', shares: 1 });
  const before = s.firstPriceDay();
  assert.equal(add({ type: 'Deposit', date: '2026-03-02', amount: 1000 }).ok, true);
  assert.equal(add({ type: 'Buy', date: '2026-03-02', symbol: 'AAA', shares: 5, amount: 400 }).ok, true);
  assert.ok(s.firstPriceDay() < '2026-03-02' && s.firstPriceDay() < before);
  const a = s.post({ action: 'portfolio', fresh: true }).portfolio.accounts[key];
  assert.equal(a.dates[0], '2026-03-02');
  near(a.value, 600 + 6 * s.close('AAA'), 'value');
});
