// Tests for the My investments math in apps-script/Code.gs. Run: node --test
// Code.gs is loaded as is; the functions used here need no Google services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const gs = vm.createContext({});
vm.runInContext(code, gs);

// All prices and amounts here are made up
const DAYS = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'];
const PX = { dates: DAYS, close: { VOO: [100, 110, 110, 120], AAA: [50, 50, 60, 66] } };
const ACCT = [{ key: 'A', name: 'Test', color: '#000000' }];
const t = (date, type, symbol, shares, amount) => ({ account: 'A', date, type, symbol, shares, amount });

function replay(txns, { px = PX, divs = [], accts = ACCT } = {}) {
  const copy = JSON.parse(JSON.stringify({ txns, px, divs, accts }));
  return JSON.parse(JSON.stringify(gs.replayPortfolio_(copy.txns, copy.px, copy.divs, copy.accts)));
}
const near = (got, want, what) => assert.ok(Math.abs(got - want) < 0.02, `${what || 'value'}: got ${got}, want ${want}`);
const sum = o => Object.values(o).reduce((s, v) => s + v, 0);
const partsMatch = a => near(sum(a.gap.holdings) + a.gap.cash + a.gap.statement, a.diff, 'parts against total');

test('value, money in and the VOO comparison', () => {
  // Put in 1,000 and buy 20 AAA the same day. AAA ends at 66, VOO goes 100 to 120.
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-02', 'Buy', 'AAA', 20, -1000)]).accounts.A;
  near(a.value, 1320);
  near(a.net, 1000);
  near(a.voo, 1200);
  near(a.diff, 120);
  near(a.gap.holdings.AAA, 120);
  near(a.gap.cash, 0);
  partsMatch(a);
});

test('money left in cash shows as its own part', () => {
  // 1,000 in on day one, bought only on day two after VOO rose 10%
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-05', 'Buy', 'AAA', 20, -1000)]).accounts.A;
  // Waiting cost: the 1,000 would have been 10 VOO shares; buying later only matches 1000/110
  near(a.gap.cash, -(10 - 1000 / 110) * 120, 'waiting');
  near(a.gap.holdings.AAA, 1320 - (1000 / 110) * 120, 'AAA');
  partsMatch(a);
});

test('a dividend counts for the holding that paid it', () => {
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-02', 'Buy', 'AAA', 20, -1000),
    t('2026-01-06', 'Dividend', 'AAA', null, 11)]).accounts.A;
  near(a.value, 1331);
  near(a.gap.holdings.AAA, 1320 - (10 - 11 / 110) * 120);
  near(a.gap.cash, 11 - (11 / 110) * 120);
  partsMatch(a);
});

test('interest and fees with no ticker stay with cash', () => {
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-02', 'Buy', 'AAA', 20, -1000),
    t('2026-01-06', 'Bonus', '', null, 25), t('2026-01-07', 'Fees', '', null, -5)]).accounts.A;
  near(a.gap.cash, 20);
  partsMatch(a);
});

test('a holding sold out keeps its result', () => {
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-02', 'Buy', 'AAA', 20, -1000),
    t('2026-01-06', 'Sell', 'AAA', 20, 1200)]).accounts.A;
  // Sold for 1,200 when VOO was 110. Same dollars in VOO: 10 shares bought, 1200/110 sold.
  near(a.gap.holdings.AAA, -(10 - 1200 / 110) * 120);
  near(a.value, 1200);
  partsMatch(a);
});

test('VOO dividends, a withdrawal and a split still add up', () => {
  const px = { dates: DAYS, close: { VOO: [100, 110, 110, 120], AAA: [50, 50, 30, 33] } };
  const a = replay([t('2026-01-02', 'Deposit', '', null, 2000), t('2026-01-02', 'Buy', 'AAA', 20, -1000),
    t('2026-01-06', 'Split', 'AAA', 20, 0), t('2026-01-07', 'Withdrawal', '', null, -300)],
  { px, divs: [{ date: '2026-01-05', amt: 1 }] }).accounts.A;
  near(a.value, 40 * 33 + 700);
  near(a.net, 1700);
  partsMatch(a);
});

test('a statement value that differs gets its own line', () => {
  const accts = [{ key: 'A', name: 'Test', color: '#000000', value: 1325, valueDate: '2026-01-07' }];
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-02', 'Buy', 'AAA', 20, -1000)], { accts }).accounts.A;
  near(a.value, 1325);
  near(a.gap.statement, 5);
  partsMatch(a);
});

// The overlap math lives in the page, so it is read out of the page
const page = readFileSync(new URL('../site/portfolio.html', import.meta.url), 'utf8').replace(/\r/g, '');
const pick = (from, to) => page.slice(page.indexOf(from), page.indexOf(to));
const ov = vm.createContext({});
vm.runInContext(pick('const SAME=', '// Rough sample weights') + pick('function overlapFor', 'function renderOverlap'), ov);

test('fund overlap adds up each company across funds and direct shares', () => {
  const top = [{ symbol: 'F1', value: 1000 }, { symbol: 'F2', value: 500 }, { symbol: 'AAA', value: 100 }, { symbol: 'BOND', value: 50 }];
  const info = {
    F1: { kind: 'fund', top: [['AAA', 'A', .10], ['GOOG', 'G', .02], ['GOOGL', 'G', .03], ['ONLY', 'O', .5]] },
    F2: { kind: 'fund', top: [['AAA', 'A', .20], ['GOOGL', 'G', .04]] },
    AAA: { kind: 'stock' }, BOND: { kind: 'fund', top: [['BISXX', 'Cash', .03]] },
  };
  const w = JSON.parse(JSON.stringify(ov.overlapFor(top, info)));
  assert.deepEqual(w.companies.map(c => c.symbol), ['AAA', 'GOOGL']); // ONLY appears once
  near(w.companies[0].value, 100 + 100 + 100);
  near(w.companies[1].value, 1000 * .05 + 500 * .04);
  assert.equal(w.pairs[0].shared, 2);
  near(w.pairs[0].pct, .10 + .04);
  assert.deepEqual(w.missing, ['BOND']);
});

test('comparing with another ticker buys the same money on the same dates', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function totalIndex', 'async function fetchBench'), b);
  const plain = v => JSON.parse(JSON.stringify(v));
  // 100, then 110 with a 1.10 dividend, then 121
  const ix = b.totalIndex(DAYS.slice(0, 3), [100, 110, 121], { dates: [DAYS[1]], amt: [1.1] });
  near(ix.tr[1], 111.1);
  near(ix.tr[2], 122.21);
  // 1,000 in on day one, 500 out on day three
  const got = plain(b.sameMoney(DAYS.slice(0, 3), [1000, 1000, 500], ix));
  near(got[1], 1111);
  near(got[2], 1222.1 - 500);
  assert.equal(b.sameMoney(['2025-12-31'], [1], ix), null); // the ticker had not started
  near(b.xirr([['2025-01-01', -100], ['2026-01-01', 110]]) * 100, 10, 'yearly return');
});

test('for VOO the page method matches the Sheet method', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function totalIndex', 'async function fetchBench'), b);
  const divs = [{ date: '2026-01-06', amt: 1.5 }];
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-07', 'Deposit', '', null, 300)], { divs }).accounts.A;
  const ix = b.totalIndex(DAYS, PX.close.VOO, { dates: ['2026-01-06'], amt: [1.5] });
  near(b.sameMoney(a.dates, a.series_in, ix).at(-1), a.voo, 'same money');
});

test('the page splits the gap the same way the Sheet does, for any ticker', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function totalIndex', 'async function fetchBench'), b);
  const divs = [{ date: '2026-01-06', amt: 1.5 }];
  const a = replay([t('2026-01-02', 'Deposit', '', null, 1000), t('2026-01-05', 'Buy', 'AAA', 10, -500),
    t('2026-01-06', 'Sell', 'AAA', 4, 240), t('2026-01-07', 'Deposit', '', null, 300)], { divs }).accounts.A;
  a.base = { gap: a.gap };
  const voo = b.totalIndex(DAYS, PX.close.VOO, { dates: ['2026-01-06'], amt: [1.5] });
  const same = JSON.parse(JSON.stringify(b.whyParts(a, voo)));
  near(same.holdings.AAA, a.gap.holdings.AAA, 'holding');
  near(same.cash, a.gap.cash, 'cash');
  // Another ticker: the parts still add up to value minus the same money in it
  const other = b.totalIndex(DAYS, [10, 12, 9, 15]);
  const parts = JSON.parse(JSON.stringify(b.whyParts(a, other)));
  near(sum(parts.holdings) + parts.cash + parts.statement, a.value - b.sameMoney(a.dates, a.series_in, other).at(-1), 'total');
});

test('the demo never credits a gap to the ticker it is compared with', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function demoOwn', 'function demoData'), b);
  const a = { holdings: [{ symbol: 'VOO', shares: 1, close: 100 }, { symbol: 'AAA', shares: 3, close: 100 }],
    gap: { holdings: { VOO: 40, AAA: -10 }, cash: -5, statement: 0 } };
  b.demoOwn(a, 'VOO');
  assert.equal(a.gap.holdings.VOO, 0);
  near(a.gap.holdings.AAA, 30, 'the rest keeps the total');
});

test('the split at latest prices adds up and leaves the compared holding at zero', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function liveGap', "// VOO's price now divided"), b);
  // Closed at 100 with 2 VOO and 1 AAA, then bought 1 more VOO for 101 afterwards
  const a = { asof: '2026-01-07', recent: [{ date: '2026-01-08', symbol: 'VOO', shares: 1, cash: -101, flow: 0 }],
    gap: { holdings: { VOO: 0, AAA: 20 }, cash: -5 }, why: { worth: { VOO: 200, AAA: 100 }, cash: 150 } };
  const now = { rows: [{ symbol: 'VOO', value: 303 }, { symbol: 'AAA', value: 110 }], cash: 49 };
  const g = JSON.parse(JSON.stringify(b.liveGap(a, now, 1.01)));
  near(g.holdings.VOO, 303 - 202 - 101, 'own ticker');
  near(g.holdings.AAA, 110 - 80 * 1.01, 'other holding');
  const sameMoneyNow = (200 + 80 + 155) * 1.01;
  near(sum(g.holdings) + g.cash, 303 + 110 + 49 - sameMoneyNow, 'total');
});

test('What if moves money without making or losing any', () => {
  const b = vm.createContext({});
  vm.runInContext('const CASH="$CASH";' + pick('function switched', 'const wiAccounts'), b);
  const accounts = [{ cash: 100, rows: [{ symbol: 'AAA', value: 500 }] }, { cash: 0, rows: [{ symbol: 'AAA', value: 300 }] }];
  const total = list => sum(Object.fromEntries(list[0].rows.map(r => [r.symbol, r.value]))) + list[0].cash;
  const s = JSON.parse(JSON.stringify(b.switched(accounts, 'AAA', 'BBB', 600)));
  near(total(s.before), 900, 'before');
  near(total(s.after), 900, 'after');
  near(s.after[0].rows.find(r => r.symbol === 'BBB').value, 600, 'bought');
  // Asking for more than is there moves what is there
  near(b.switched(accounts, '$CASH', 'BBB', 5000).moved, 100, 'cash');
  near(b.switched(accounts, 'ZZZ', 'BBB', 50).moved, 0, 'not held');
});

test('the Worker sorts a new ticker the same way the Sheet does', () => {
  const src = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const w = vm.createContext({});
  vm.runInContext(src.slice(src.indexOf('const DEVELOPED'), src.indexOf('async function whatif')), w);
  const gs = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), gs);
  const fund = (categoryName, stockPosition, bondPosition) => ({ price: { quoteType: 'ETF', longName: 'F' },
    fundProfile: { categoryName }, topHoldings: { stockPosition: { raw: stockPosition }, bondPosition: { raw: bondPosition } } });
  const firm = (country, cap) => ({ price: { quoteType: 'EQUITY', longName: 'C', marketCap: { raw: cap } }, summaryProfile: { country } });
  const cases = [fund('Large Blend', .99, 0), fund('Foreign Large Blend', .98, 0), fund('Diversified Emerging Mkts', .97, 0),
    fund('Intermediate Core Bond', 0, .99), fund('Small/Mid Blend', 1, 0), fund('Mid-Cap Growth', 1, 0),
    firm('United States', 5e10), firm('Japan', 5e9), firm('Brazil', 1e9)];
  cases.forEach((r, i) => {
    const row = gs.fundRow_('X', r), got = JSON.parse(JSON.stringify(w.categories('X', r)));
    assert.deepEqual([...got.type, ...got.region, ...got.size], [...row.slice(3, 12)].map(Number), 'case ' + i);
    assert.equal(got.company, row[2] === 'Company', 'company ' + i);
  });
});

test('gain over what you paid adds the earlier gain to the gain since', () => {
  const b = vm.createContext({});
  vm.runInContext(pick('function ownedFor', 'function paintCards'), b);
  // Started at 1,000, of which 600 had a price: paid 450 for it. Now worth 1,100 with 50 added.
  const a = { started: { date: '2026-01-02', only: true, paid: 450, paidValue: 600, missing: ['ZZZ'] } };
  const got = JSON.parse(JSON.stringify(b.ownedFor([a], 1100, 1050)));
  near(got.gain, 200, 'gain');
  assert.equal(got.since, '2026-01-02');
  assert.equal(b.ownedFor([{}], 1, 1), null);
  assert.equal(b.ownedFor([a, {}], 1100, 1050).since, null);
});

test('the Sheet web app serves nothing to a web address and checks the token in the body', () => {
  const app = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'made-up' }) },
    ContentService: { MimeType: {}, createTextOutput: s => ({ setMimeType: () => JSON.parse(s) }) },
    LockService: { getScriptLock: () => { throw new Error('reading must not lock'); } },
  });
  vm.runInContext(code, app);
  app.portfolio_ = () => ({ portfolio: 'ok' });
  const post = body => app.doPost({ postData: { contents: JSON.stringify(body) } });
  assert.equal(app.doGet({ parameter: { token: 'made-up', action: 'portfolio' } }).error, 'unknown action');
  assert.equal(post({ action: 'portfolio', token: 'wrong' }).error, 'unauthorized');
  assert.equal(post({ action: 'portfolio', token: 'made-up' }).portfolio, 'ok');
});
