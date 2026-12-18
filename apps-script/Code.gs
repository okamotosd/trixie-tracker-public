// My investments: the web app behind site/portfolio.html. Current version: v21.
// Paste into Extensions > Apps Script inside your Google Sheet, replacing all of the old code.
// Then Deploy > Manage deployments > New version. Set a Script Property named TOKEN
// (Project Settings > Script Properties). Run installDailyPriceUpdate once.
// v21 fills Portfolio Funds for every new ticker (no 10 a run), names each one it cannot fill in the log and on a Portfolio Notes tab, and adds fillFundsNow to run by hand.
// v20 can start from an empty Sheet: add accounts and what you already own from the page.
// v19 sends each holding's trades, so the page can explain the gap against any ticker.
// v18 takes the token only in the request body, so it is never part of a web address.
// v17 adds gap: how much each holding and cash put you ahead of or behind VOO.
// v16 fills in Portfolio Funds for a new ticker (run checkFunds once to test it).
// v15 removed the old price, dividend, range and analyst lookups. The site gets those from
// worker/index.js. Older version notes are in git history.
// Nothing is served to a plain web address.
function doGet() {
  return json_({ error: 'unknown action' });
}

function doPost(e) {
  let lock = null;
  try {
    const body = JSON.parse(e.postData.contents);
    if (!authorized_(body.token)) return json_({ error: 'unauthorized' });
    // Reading needs no lock. Only changes to the Sheet wait their turn.
    if (body.action === 'portfolio') return json_(portfolio_(body.fresh === true));
    if (body.action === 'asof') return json_(asOf_(body.account, body.date));
    lock = LockService.getScriptLock();
    lock.waitLock(20000);
    if (body.action === 'addTxn') return json_(addTxn_(body));
    if (body.action === 'undoTxn') return json_(undoTxn_());
    if (body.action === 'addAccount') return json_(addAccount_(body));
    return json_({ error: 'unknown action' });
  } catch (err) {
    return json_({ error: String(err) });
  } finally {
    if (lock) lock.releaseLock();
  }
}

// ---- Price history, dividends and splits (used by the daily price update) --
// History comes from the Yahoo Finance chart feed. Google does not let Apps Script read
// GOOGLEFINANCE history, so the Sheet formulas cannot be used here. The feed is unofficial.
function yahooSymbol_(sym) {
  const idx = { 'INDEXSP:.INX': '^GSPC', 'INDEXDJX:.DJI': '^DJI', 'INDEXNASDAQ:.IXIC': '^IXIC',
    'INDEXNASDAQ:NDX': '^NDX', 'INDEXRUSSELL:RUT': '^RUT' };
  // No MUTF:/NASDAQ: prefix, and BRK.B is BRK-B
  return idx[sym] || sym.replace(/^[A-Z]+:/, '').replace(/\./g, '-');
}

// Daily bars from start to end (yyyy-MM-dd). Prices are split-adjusted, not dividend-adjusted.
function history_(sym, start, end) {
  const s = start.split('-').map(Number), e = end.split('-').map(Number);
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooSymbol_(sym)) +
    '?period1=' + Math.floor(Date.UTC(s[0], s[1] - 1, s[2]) / 1000) +
    '&period2=' + (Math.floor(Date.UTC(e[0], e[1] - 1, e[2]) / 1000) + 86400) + '&interval=1d';
  let res, j;
  try {
    res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  } catch (err) {
    return { error: 'No price data for ' + sym + '. Could not reach the price source.' };
  }
  const code = res.getResponseCode();
  if (code !== 200) return { error: 'No price data for ' + sym + '. The price source answered ' + code + '.' };
  try { j = JSON.parse(res.getContentText()); } catch (err) { j = null; }
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  const q = r && r.timestamp && r.indicators && r.indicators.quote && r.indicators.quote[0];
  if (!q) return { error: 'No price data for ' + sym + '.' };
  const out = { dates: [], high: [], low: [], close: [] };
  const round = v => Math.round(v * 10000) / 10000;
  r.timestamp.forEach((t, i) => {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if (!(h > 0 && l > 0 && c > 0)) return;
    out.dates.push(Utilities.formatDate(new Date(t * 1000), 'America/New_York', 'yyyy-MM-dd'));
    out.high.push(round(h)); out.low.push(round(l)); out.close.push(round(c));
  });
  if (!out.dates.length) return { error: 'No price data for ' + sym + '.' };
  const now = r.meta && r.meta.regularMarketPrice;
  out.price = now > 0 ? now : out.close[out.close.length - 1];
  return out;
}

// Dates are ex-dividend dates. Amounts are per share and adjusted for splits.
// Returns { dates, amt } or { error }. Same unofficial Yahoo feed as above.
function fetchDividends_(sym, start, end) {
  // Yahoo spells tickers its own way: no MUTF:/NASDAQ: prefix, and BRK.B is BRK-B
  const yahoo = sym.replace(/^[A-Z]+:/, '').replace(/\./g, '-');
  const s = start.split('-').map(Number), e = end.split('-').map(Number);
  const p1 = Math.floor(Date.UTC(s[0], s[1] - 1, s[2]) / 1000);
  const p2 = Math.floor(Date.UTC(e[0], e[1] - 1, e[2]) / 1000) + 86400;
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahoo) +
    '?period1=' + p1 + '&period2=' + p2 + '&interval=1d&events=div';
  let res;
  try {
    res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  } catch (err) {
    return { error: 'Could not reach the dividend source.' };
  }
  const code = res.getResponseCode();
  if (code === 429) return { error: 'The dividend source is limiting requests. Try again in a few minutes.' };
  if (code !== 200) return { error: 'The dividend source answered ' + code + ' for ' + sym + '.' };
  let j;
  try { j = JSON.parse(res.getContentText()); } catch (err) { return { error: 'The dividend source sent something unexpected.' }; }
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r) return { error: 'No dividend data for ' + sym + '.' };
  const list = r.events && r.events.dividends ? Object.keys(r.events.dividends).map(k => r.events.dividends[k]) : [];
  list.sort((a, b) => a.date - b.date);
  return {
    dates: list.map(x => Utilities.formatDate(new Date(x.date * 1000), 'America/New_York', 'yyyy-MM-dd')),
    amt: list.map(x => Math.round(x.amount * 1000000) / 1000000)
  };
}

// Stock splits from start to end. Returns { list: [{date, ratio}] } or { error }.
function fetchSplits_(sym, start, end) {
  const s = start.split('-').map(Number), e = end.split('-').map(Number);
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooSymbol_(sym)) +
    '?period1=' + Math.floor(Date.UTC(s[0], s[1] - 1, s[2]) / 1000) +
    '&period2=' + (Math.floor(Date.UTC(e[0], e[1] - 1, e[2]) / 1000) + 86400) + '&interval=1d&events=split';
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (res.getResponseCode() !== 200) return { error: 'No split data for ' + sym + '.' };
    const r = JSON.parse(res.getContentText()).chart.result[0];
    const found = r.events && r.events.splits ? r.events.splits : {};
    return { list: Object.keys(found).map(k => ({
      date: Utilities.formatDate(new Date(found[k].date * 1000), 'America/New_York', 'yyyy-MM-dd'),
      ratio: found[k].numerator / found[k].denominator
    })).filter(x => x.ratio > 0) };
  } catch (err) {
    return { error: 'No split data for ' + sym + '.' };
  }
}

// ---- Portfolio (My investments page) --------------------------------------
// POST {action: 'portfolio', token}  Returns { portfolio: {...} } or { error: '...' }.
// Reads four tabs. Import them once from the CSV files, then edit them like any sheet:
//   Portfolio Accounts       one row per account: name, color, statement value and notes
//   Portfolio Txns           every buy, sell, dividend, fee, deposit and withdrawal
//   Portfolio Prices         one row per trading day, one column per symbol, actual closes
//   Portfolio VOO Dividends  VOO ex-dividend dates and amounts, for the S&P 500 line
// updatePortfolioPrices adds new days from Yahoo. installDailyPriceUpdate runs it every morning.
const PF = { funds: 'Portfolio Funds', accounts: 'Portfolio Accounts', txns: 'Portfolio Txns', prices: 'Portfolio Prices', divs: 'Portfolio VOO Dividends', notes: 'Portfolio Notes' };

// fresh: skip the saved answer and read the Sheet again
function portfolio_(fresh) {
  const cache = CacheService.getScriptCache();
  const hit = fresh ? null : cacheGetBig_(cache, 'pf12');
  if (hit) return { portfolio: JSON.parse(hit) };
  let input;
  try { input = readPortfolio_(); } catch (err) { return { error: String(err.message || err) }; }
  const out = replayPortfolio_(input.txns, input.px, input.divs, input.accts,
    Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd'));
  out.funds = readFunds_();
  // Every account, so the page can add to one that has nothing in it yet
  out.accts = input.accts.map(a => ({ key: a.key, name: a.name, color: a.color }));
  if (!out.order.length) {
    // Rows that should show but cannot mean the prices are missing
    if (input.txns.some(t => t.date <= lastPriceDay_(input.px))) return { error: 'No accounts to show. Check the Key column in Portfolio Accounts and run updatePortfolioPrices.' };
    return { portfolio: { empty: true, accts: out.accts, accounts: {}, order: [], pending: input.txns.length,
      lastPriceDate: lastPriceDay_(input.px), funds: out.funds } };
  }
  out.estimates = input.accts.filter(a => a.estimated && out.accounts[a.key])
    .map(a => a.name + ': ' + a.estimated).join(' ');
  if (out.estimates) out.estimates = 'Estimated. ' + out.estimates;
  cachePutBig_(cache, 'pf12', JSON.stringify(out), 600);
  return { portfolio: out, fresh: !!fresh };
}

// Run from the editor to see the numbers the page will show (View > Logs).
function checkPortfolio() {
  const input = readPortfolio_();
  const out = replayPortfolio_(input.txns, input.px, input.divs, input.accts);
  out.order.forEach(k => {
    const a = out.accounts[k];
    Logger.log(a.name + ' as of ' + a.asof + ': value ' + a.value + ' (' + a.valueSource + '), money in ' + a.net +
      ', S&P 500 ' + Math.round(a.voo * 100) / 100 + ', difference ' + Math.round(a.diff * 100) / 100);
  });
  Logger.log('All: value ' + out.total.value + ', S&P 500 ' + Math.round(out.total.voo * 100) / 100 +
    ', difference ' + Math.round(out.total.diff * 100) / 100 + '. Prices through ' + out.lastPriceDate + '.');
}

function readPortfolio_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  const tab = name => {
    const sh = ss.getSheetByName(name);
    if (!sh) throw new Error('The tab "' + name + '" is missing. Import it from the CSV file.');
    return sh.getDataRange().getValues();
  };
  const day = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').trim().slice(0, 10);
  const num = v => v === '' || v === null ? null : Number(v);
  const okDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

  // Key, Name, Where, Color, Values through (not used), Statement value, Statement date, Cash view, Note, Estimated
  const accts = tab(PF.accounts).slice(1).filter(r => String(r[0]).trim()).map(r => ({
    key: String(r[0]).trim(), name: String(r[1] || r[0]).trim(), where: String(r[2] || '').trim(),
    color: /^#[0-9a-fA-F]{6}$/.test(String(r[3]).trim()) ? String(r[3]).trim() : '#4a4af0',
    value: num(r[5]), valueDate: day(r[6]),
    cashView: /^y/i.test(String(r[7])), note: String(r[8] || ''), estimated: String(r[9] || '')
  }));

  // Account, Date, Type, Symbol, Shares, Amount, Note, Paid
  const txns = [];
  tab(PF.txns).slice(1).forEach((r, i) => {
    const d = day(r[1]);
    if (!String(r[0]).trim() || !okDay(d)) return;
    txns.push({ i: i, account: String(r[0]).trim(), date: d, type: String(r[2]).trim(),
      symbol: String(r[3] || '').trim().toUpperCase(), shares: num(r[4]), amount: num(r[5]) || 0,
      note: String(r[6] || ''), paid: num(r[7]) });
  });
  txns.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i);

  // Date, VOO, AGG, ...
  const p = tab(PF.prices), head = p[0].map(h => String(h).trim().toUpperCase());
  if (head.indexOf('VOO') < 0) throw new Error('The Portfolio Prices tab needs a VOO column.');
  const px = { dates: [], close: {} };
  head.slice(1).forEach(s => { if (s) px.close[s] = []; });
  p.slice(1).forEach(r => {
    const d = day(r[0]);
    if (!okDay(d)) return;
    px.dates.push(d);
    head.slice(1).forEach((s, j) => { if (s) { const v = num(r[j + 1]); px.close[s].push(v > 0 ? v : null); } });
  });

  // Ex-date, Per share
  const divs = tab(PF.divs).slice(1).map(r => ({ date: day(r[0]), amt: Number(r[1]) }))
    .filter(d => okDay(d.date) && d.amt > 0);
  return { accts: accts, txns: txns, px: px, divs: divs };
}

// Optional tab. Ticker, Name, Kind, Stocks, Bonds, Other, US, Developed, Emerging, Large, Mid, Small
// (percents, 0 to 100; region and size describe the stock part). null if the tab is missing.
function readFunds_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PF.funds);
  if (!sh) return null;
  const out = {};
  sh.getDataRange().getValues().slice(1).forEach(r => {
    const symbol = String(r[0] || '').trim().toUpperCase();
    if (!symbol) return;
    const n = i => { const v = Number(r[i]); return v > 0 ? Math.min(v, 100) : 0; };
    out[symbol] = { name: String(r[1] || ''), company: /^company/i.test(String(r[2])),
      type: [n(3), n(4), n(5)], region: [n(6), n(7), n(8)], size: [n(9), n(10), n(11)] };
  });
  return out;
}

// Adds a row for each trading day through yesterday, then fills every blank price for a
// symbol on the days you held it, going by Portfolio Txns. A ticker you have never held
// gets its own column, filled from its first purchase. Existing prices are not changed.
// Splits are undone, so the Sheet keeps actual closes. A new ticker whose fetched price is
// far from your trade price is left blank and named in the log.
function updatePortfolioPrices() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  const sh = ss.getSheetByName(PF.prices);
  if (!sh) throw new Error('The tab "' + PF.prices + '" is missing.');
  const txns = readPortfolio_().txns;
  const all = sh.getDataRange().getValues();
  const head = all[0].map(h => String(h).trim().toUpperCase());
  const rows = all.slice(1);
  const day = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10);
  let dates = rows.map(r => day(r[0]));
  const nextDay = s => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const today = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd');
  const end = Utilities.formatDate(new Date(Date.now() - 86400000), 'America/New_York', 'yyyy-MM-dd');
  const daysBefore = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

  // Days before the first row: a new Sheet, or an entry dated earlier than the prices go
  const first = txns.reduce((m, t) => t.date < m ? t.date : m, today);
  let earlier = 0;
  if (!dates.length || first < dates[0]) {
    const stop = dates.length ? daysBefore(dates[0], 1) : end;
    const old = history_('VOO', daysBefore(first < end ? first : end, 14), stop);
    if (old.error) Logger.log('VOO: ' + old.error);
    else {
      const extra = [];
      old.dates.forEach((d, k) => {
        if (d <= stop) extra.push(head.map((h, j) => j === 0 ? d : h === 'VOO' ? old.close[k] : ''));
      });
      rows.unshift.apply(rows, extra);
      dates = rows.map(r => day(r[0]));
      earlier = extra.length;
    }
  }
  if (!dates.length) throw new Error('Could not get VOO prices to start the Portfolio Prices tab. Try again in a few minutes.');
  const from = nextDay(dates[dates.length - 1]);

  // New trading days, taken from VOO
  let added = 0;
  if (from < today) {
    const voo = history_('VOO', from, end);
    if (voo.error) Logger.log('VOO: ' + voo.error);
    else voo.dates.forEach((d, k) => {
      if (d < from || d > end) return;
      rows.push(head.map((h, j) => j === 0 ? d : h === 'VOO' ? voo.close[k] : ''));
      dates.push(d);
      added++;
    });
  }

  // Columns for tickers that are in Portfolio Txns but not in Portfolio Prices
  const moves = txns.filter(t => t.symbol && ['Buy', 'Sell', 'Split', 'Adjustment', 'Owned'].indexOf(t.type) >= 0);
  const newSymbols = [];
  moves.forEach(t => {
    if (head.indexOf(t.symbol) >= 0) return;
    head.push(t.symbol);
    newSymbols.push(t.symbol);
    rows.forEach(r => r.push(''));
  });

  const changed = [], failed = [], suspect = [];
  head.forEach((s, j) => {
    if (j === 0 || !s) return;
    const mine = moves.filter(t => t.symbol === s), had = rows.map(r => Number(r[j]) || 0);
    const need = heldWithoutPrice_(mine, dates, had);
    if (!need.length) return;
    // A few extra rows on each side, so there are prices already in the Sheet to compare with
    const lo = dates[Math.max(0, need[0] - 10)], hi = dates[Math.min(dates.length - 1, need[need.length - 1] + 10)];
    const got = history_(s, lo, hi);
    const splits = got.error ? got : fetchSplits_(s, lo, today);
    if (splits.error) { failed.push(s); return; }
    const actual = {};     // date -> close with listed splits undone
    got.dates.forEach((d, k) => {
      actual[d] = got.close[k] * splits.list.reduce((f, x) => x.date > d ? f * x.ratio : f, 1);
    });
    const known = [];
    had.forEach((v, i) => { if (v > 0 && actual[dates[i]]) known.push(i); });
    // With nothing to compare with, the first trade price has to be close to the fetched price
    if (!known.length) {
      const t = mine.filter(t => (t.type === 'Buy' || t.type === 'Sell') && t.amount && t.shares)[0];
      const d = t && got.dates.filter(d => d >= t.date)[0];
      const ratio = d ? actual[d] / Math.abs(t.amount / t.shares) : 1;
      if (ratio < 0.75 || ratio > 1.33) { suspect.push(s); return; }
    }
    let filled = 0;
    need.forEach(i => {
      if (!actual[dates[i]]) return;
      // Yahoo sometimes restates old closes without listing a split (AZN did). If the nearest
      // price in the Sheet disagrees by a lot, scale to match the Sheet.
      let scale = 1;
      if (known.length) {
        const k = known.reduce((m, x) => Math.abs(x - i) < Math.abs(m - i) ? x : m, known[0]);
        const c = had[k] / actual[dates[k]];
        if (c < 0.75 || c > 1.33) scale = c;
      }
      rows[i][j] = round4_(actual[dates[i]] * scale);
      filled++;
    });
    if (filled) changed.push(j);
  });

  // Write the new rows, the new headers and only the columns that changed
  const width = head.length, height = rows.length + 1;
  if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
  if (sh.getMaxRows() < height) sh.insertRowsAfter(sh.getMaxRows(), height - sh.getMaxRows());
  newSymbols.forEach(s => sh.getRange(1, head.indexOf(s) + 1).setValue(s));
  if (earlier) {
    // Rows moved down, so write the whole table
    sh.getRange(2, 1, rows.length, 1).setNumberFormat('yyyy-mm-dd');
    sh.getRange(2, 1, rows.length, width).setValues(rows);
  } else if (added) {
    sh.getRange(all.length + 1, 1, added, 1).setNumberFormat('yyyy-mm-dd');
    sh.getRange(all.length + 1, 1, added, width).setValues(rows.slice(-added));
  }
  if (!earlier) changed.forEach(j => sh.getRange(2, j + 1, rows.length, 1).setValues(rows.map(r => [r[j]])));
  Logger.log('Added ' + added + ' day(s) of prices.' +
    (newSymbols.length ? ' New tickers: ' + newSymbols.join(', ') + '.' : '') +
    (failed.length ? ' No data for: ' + failed.join(', ') + '.' : '') +
    (suspect.length ? ' Not filled, price does not match your trade: ' + suspect.join(', ') + '.' : ''));

  // New VOO ex-dividend dates for the S&P 500 line
  const dsh = ss.getSheetByName(PF.divs);
  if (dsh) {
    const dv = dsh.getDataRange().getValues();
    const seen = dv.slice(1).map(r => r[0] instanceof Date ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : String(r[0]).slice(0, 10));
    const newest = seen.reduce((m, d) => d > m ? d : m, '2000-01-01');
    // Rows added before the old start need the dividends from then too
    const f = fetchDividends_('VOO', earlier ? dates[0] : nextDay(newest), end);
    if (!f.error) {
      const add = f.dates.map((d, i) => [d, f.amt[i]]).filter(r => seen.indexOf(r[0]) < 0);
      if (add.length) dsh.getRange(dv.length + 1, 1, add.length, 2).setValues(add);
      if (add.length) Logger.log('Added ' + add.length + ' VOO dividend(s).');
    } else Logger.log('VOO dividends: ' + f.error);
  }
  // Categories for any held ticker that has none yet, for the Mix section
  try { fillFunds_(txns); } catch (err) { Logger.log('Portfolio Funds: ' + err); }
  cacheDelBig_(CacheService.getScriptCache(), 'pf12');
}

function lastPriceDay_(px) {
  for (let i = px.dates.length - 1; i >= 0; i--) if (px.close.VOO[i] > 0) return px.dates[i];
  return '';
}

// An Owned row is something you already had when you started: its Amount is what it was worth then.
// It counts as putting that much money in and buying the shares. Without a ticker it is cash.
function expandOwned_(txns) {
  const out = [];
  txns.forEach(t => {
    if (t.type !== 'Owned') { out.push(t); return; }
    out.push(Object.assign({}, t, { type: 'Deposit', symbol: '', shares: null }));
    if (t.symbol) out.push(Object.assign({}, t, { type: 'Buy' }));
  });
  return out;
}

// ---- Categories for new tickers --------------------------------------------
// Adds a Portfolio Funds row, marked Auto, for each held ticker without one. Existing rows are
// never changed. A part that Yahoo does not say is left blank, so the page shows it as Unsorted.
const FUND_HEAD = ['Ticker', 'Name', 'Kind', 'Stocks', 'Bonds', 'Other', 'US', 'Developed', 'Emerging', 'Large', 'Mid', 'Small', 'Basis'];
const DEVELOPED = ['Canada', 'United Kingdom', 'Ireland', 'France', 'Germany', 'Switzerland', 'Netherlands', 'Belgium',
  'Luxembourg', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Italy', 'Spain', 'Portugal', 'Austria', 'Japan', 'Australia',
  'New Zealand', 'Singapore', 'Hong Kong', 'Israel', 'South Korea', 'Bermuda'];

// Looks up every held ticker with no row, until budgetMs is spent. Nothing is skipped quietly: a ticker
// Yahoo cannot sort, or one left for the next run, is logged and listed on the Portfolio Notes tab.
// Returns { added, skipped: [[ticker, why]], left }.
function fillFunds_(txns, budgetMs) {
  const held = {};
  txns.forEach(t => {
    if (!t.symbol) return;
    const st = held[t.account] || (held[t.account] = { shares: {}, cash: 0 });
    applyTxn_(st, t);
  });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const have = readFunds_() || {}, want = [];
  Object.keys(held).forEach(a => Object.keys(held[a].shares).forEach(k => {
    if (held[a].shares[k] > 0.001 && !have[k] && want.indexOf(k) < 0) want.push(k);
  }));
  // Stop starting lookups when the time is used up, to stay inside the 6 minute script limit
  const stopAt = Date.now() + (budgetMs || 150000);
  const rows = [], skipped = [];
  let i = 0;
  for (; i < want.length && Date.now() < stopAt; i++) {
    const r = yahooProfile_(want[i]), row = fundRow_(want[i], r);
    if (row) rows.push(row); else skipped.push([want[i], fundWhy_(r)]);
  }
  const left = want.length - i;
  if (rows.length) {
    let sh = ss.getSheetByName(PF.funds);
    if (!sh) { sh = ss.insertSheet(PF.funds); sh.getRange(1, 1, 1, FUND_HEAD.length).setValues([FUND_HEAD]); }
    const last = sh.getLastRow();
    if (sh.getMaxRows() < last + rows.length) sh.insertRowsAfter(sh.getMaxRows(), last + rows.length - sh.getMaxRows());
    sh.getRange(last + 1, 1, rows.length, FUND_HEAD.length).setValues(rows);
    Logger.log('Portfolio Funds: added ' + rows.map(r => r[0]).join(', ') + '.');
  }
  skipped.forEach(s => Logger.log('Portfolio Funds: could not fill ' + s[0] + '. ' + s[1]));
  if (left) Logger.log('Portfolio Funds: ' + left + ' ticker(s) not tried yet (out of time): ' + want.slice(i).join(', ') + '. Run fillFundsNow or wait for tomorrow.');
  if (!want.length) Logger.log('Portfolio Funds: every held ticker already has a row.');
  writeFundNotes_(ss, skipped, want.slice(i));
  return { added: rows.map(r => r[0]), skipped: skipped, left: left };
}

// The Portfolio Notes tab holds only the latest run: what could not be filled and what was not tried.
// It is made when there is something to say, and left holding a one line "all filled" otherwise.
function writeFundNotes_(ss, skipped, untried) {
  let sh = ss.getSheetByName(PF.notes);
  if (!sh && !skipped.length && !untried.length) return;
  if (!sh) sh = ss.insertSheet(PF.notes);
  const when = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm');
  const rows = [['Ticker', 'Status', 'What to do', 'Last run']];
  skipped.forEach(s => rows.push([s[0], s[1], 'Add a row for it on Portfolio Funds by hand. The script never changes a row you added.', when]));
  untried.forEach(k => rows.push([k, 'Not tried yet, the run ran out of time.', 'Run fillFundsNow, or wait for the next daily run.', when]));
  if (rows.length === 1) rows.push(['', 'Every held ticker has a row on Portfolio Funds.', '', when]);
  if (sh.getLastRow() > 0) sh.clearContents();
  sh.getRange(1, 1, rows.length, 4).setValues(rows);
}

// Why fundRow_ gave nothing for this Yahoo answer (r may be null). Plain words for the log and the Notes tab.
function fundWhy_(r) {
  if (!r || !r.price) return 'Yahoo gave no answer for this ticker (unknown ticker, or Yahoo refused the request).';
  const kind = String(r.price.quoteType || '');
  if (kind === 'EQUITY') return 'Yahoo gave no usable data for this stock.';
  if (kind === 'ETF' || kind === 'MUTUALFUND') return 'Yahoo has no stock and bond split for this fund, so its mix is unknown.';
  return 'Yahoo calls this "' + (kind || 'unknown') + '", not a stock or fund.';
}

// Run by hand from the Apps Script editor (pick fillFundsNow, press Run). Same as the daily fill, with
// the most time the script is allowed, then a message saying what happened.
function fillFundsNow() {
  const res = fillFunds_(readPortfolio_().txns, 270000);
  const msg = 'Added ' + res.added.length + '. Could not fill ' + res.skipped.length +
    (res.skipped.length ? ' (' + res.skipped.map(s => s[0]).join(', ') + ', see Portfolio Notes)' : '') +
    '. Not tried yet ' + res.left + '.';
  Logger.log(msg);
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'Portfolio Funds', 20); } catch (err) { }
  try { cacheDelBig_(CacheService.getScriptCache(), 'pf12'); } catch (err) { }
  return res;
}

// No Google services. r: one Yahoo quoteSummary result. Returns a row for Portfolio Funds, or null.
function fundRow_(symbol, r) {
  if (!r || !r.price) return null;
  const raw = v => (v && typeof v.raw === 'number') ? v.raw : null;
  const kind = String(r.price.quoteType || '');
  const name = String(r.price.longName || r.price.shortName || symbol).replace(/^[=+\-@\s]+/, '').slice(0, 80);
  const blank = ['', '', ''];
  let type, region = blank, size = blank, company = false;
  if (kind === 'EQUITY') {
    company = true;
    type = [100, 0, 0];
    const country = String((r.summaryProfile && r.summaryProfile.country) || '');
    if (country === 'United States') region = [100, 0, 0];
    else if (DEVELOPED.indexOf(country) >= 0) region = [0, 100, 0];
    else if (country && country !== 'Cayman Islands') region = [0, 0, 100];   // Cayman says nothing about the business
    // Large is over $10 billion, small is under $2 billion
    const cap = raw(r.price.marketCap);
    if (cap > 0) size = cap >= 1e10 ? [100, 0, 0] : cap >= 2e9 ? [0, 100, 0] : [0, 0, 100];
  } else if (kind === 'ETF' || kind === 'MUTUALFUND') {
    const cat = String((r.fundProfile && r.fundProfile.categoryName) || '');
    const th = r.topHoldings || {};
    let stocks = raw(th.stockPosition), bonds = raw(th.bondPosition);
    if (!(stocks > 0) && !(bonds > 0)) {
      if (!/bond/i.test(cat)) return null;
      stocks = 0; bonds = 1;
    }
    const s = Math.min(100, Math.max(0, Math.round((stocks || 0) * 100)));
    const b = Math.min(100 - s, Math.max(0, Math.round((bonds || 0) * 100)));
    type = [s, b, 100 - s - b];
    if (s > 0) {
      const style = /^(Large|Mid-Cap|Small) (Blend|Growth|Value)$/.test(cat);    // Morningstar's US style boxes
      if (/emerging/i.test(cat)) region = [0, 0, 100];
      else if (/^Foreign/.test(cat)) region = [0, 100, 0];
      else if (style) region = [100, 0, 0];
      if (/Small\/Mid/.test(cat)) size = [0, 50, 50];
      else if (/Large/.test(cat)) size = [100, 0, 0];
      else if (/Mid-Cap/.test(cat)) size = [0, 100, 0];
      else if (/Small/.test(cat)) size = [0, 0, 100];
    }
  } else return null;
  return [symbol, name, company ? 'Company' : 'Fund'].concat(type, region, size, ['Auto']);
}

// Yahoo's quote summary is unofficial and needs a session cookie plus a matching "crumb".
function yahooProfile_(symbol) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const auth = yahooAuth_(attempt > 0);
    if (!auth) return null;
    let res;
    try {
      res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v10/finance/quoteSummary/' +
        encodeURIComponent(yahooSymbol_(symbol)) + '?modules=price,summaryProfile,topHoldings,fundProfile&crumb=' +
        encodeURIComponent(auth.crumb),
        { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Cookie': auth.cookie } });
    } catch (err) {
      return null;
    }
    if (res.getResponseCode() === 401) continue;
    if (res.getResponseCode() !== 200) return null;
    try { return JSON.parse(res.getContentText()).quoteSummary.result[0]; } catch (err) { return null; }
  }
  return null;
}

// The cookie comes from fc.yahoo.com. Both are cached for 6 hours.
function yahooAuth_(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    const hit = cache.get('yauth');
    if (hit) return JSON.parse(hit);
  }
  try {
    const r1 = UrlFetchApp.fetch('https://fc.yahoo.com/', { muteHttpExceptions: true, followRedirects: false,
      headers: { 'User-Agent': 'Mozilla/5.0' } });
    let set = r1.getAllHeaders()['Set-Cookie'] || [];
    if (!Array.isArray(set)) set = [set];
    const cookie = set.map(c => String(c).split(';')[0]).filter(c => c).join('; ');
    if (!cookie) return null;
    const r2 = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Cookie': cookie } });
    const crumb = r2.getContentText().trim();
    if (r2.getResponseCode() !== 200 || !crumb || crumb.length > 40 || /[<{ ]/.test(crumb)) return null;
    const auth = { cookie: cookie, crumb: crumb };
    cache.put('yauth', JSON.stringify(auth), 21600);
    return auth;
  } catch (err) {
    return null;
  }
}

// Run from the editor to see what would be filled in. Writes to the log, not to the Sheet.
function checkFunds() {
  ['AVGO', 'VTI', 'AGG'].forEach(k => Logger.log(JSON.stringify(fundRow_(k, yahooProfile_(k)) || k + ': no data from Yahoo')));
}

// Run once. Adds new prices every morning between 6 and 7 (Sheet time zone).
function installDailyPriceUpdate() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'updatePortfolioPrices') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('updatePortfolioPrices').timeBased().everyDays(1).atHour(6).create();
  Logger.log('Daily price update is on.');
}

// Cache values are limited to 100 KB, so long results are split into parts.
function cachePutBig_(cache, key, s, secs) {
  const n = Math.ceil(s.length / 90000), parts = { [key + '|n']: String(n) };
  for (let i = 0; i < n; i++) parts[key + '|' + i] = s.slice(i * 90000, (i + 1) * 90000);
  try { cache.putAll(parts, secs); } catch (err) { /* skip caching */ }
}
function cacheGetBig_(cache, key) {
  const n = Number(cache.get(key + '|n'));
  if (!n) return null;
  const keys = []; for (let i = 0; i < n; i++) keys.push(key + '|' + i);
  const got = cache.getAll(keys);
  if (keys.some(k => got[k] == null)) return null;
  return keys.map(k => got[k]).join('');
}
function cacheDelBig_(cache, key) {
  const n = Number(cache.get(key + '|n')) || 0, keys = [key + '|n'];
  for (let i = 0; i < n; i++) keys.push(key + '|' + i);
  cache.removeAll(keys);
}

// ---- Portfolio replay (no Google services, so it can be tested outside the Sheet) ----
// txns: [{account, date, type, symbol, shares, amount}] sorted by date (stable).
// px: { dates: [...trading days], close: { SYM: [...] } } actual closes, '' or null if none.
// vooDivs: [{date, amt}] VOO ex-dividend dates.
// accts: [{key, name, color, value, valueDate, note}] in display order.
// today: yyyy-mm-dd, sets where "this month" and "this year" start. Defaults to the last price date.
function replayPortfolio_(txns, px, vooDivs, accts, today) {
  const r2 = v => Math.round(v * 100) / 100;
  const dates = px.dates, voo = px.close.VOO;
  const divOn = {};
  vooDivs.forEach(d => { divOn[d.date] = (divOn[d.date] || 0) + d.amt; });
  const lastDate = (() => { for (let i = dates.length - 1; i >= 0; i--) if (voo[i] > 0) return dates[i]; return ''; })();

  const out = { accounts: {}, order: [], total: null };
  const totalFlows = [];
  let tNet = 0, tValue = 0, tVoo = 0;

  accts.forEach(a => {
    const mine = txns.filter(t => t.account === a.key), rows = expandOwned_(mine);
    if (!rows.length) return;
    const start = rows[0].date;
    const last = {};                // last close seen per symbol, carried forward
    const st = { shares: {}, cash: 0 };
    let moneyIn = 0, vooSh = 0, vooInvSh = 0, prevInInv = 0, ti = 0;
    const flows = [];
    const s = { dates: [], you: [], inn: [], voo: [], youInv: [], inInv: [], vooInv: [] };
    let pendingFlow = 0;            // deposits waiting for the next trading-day close
    // The same VOO shares as vooSh, split by where your money went: one entry per ticker, '' for cash.
    // Buying moves VOO shares from cash to that ticker, so each part can be compared on its own.
    const shadow = { '': 0 }, trades = [], moves = [];

    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      Object.keys(px.close).forEach(k => { const v = px.close[k][i]; if (v > 0) last[k] = v; });
      if (d < start || !(voo[i] > 0)) continue;
      if (d > lastDate) break;
      // VOO dividend on its ex-date, before today's money moves
      if (divOn[d]) {
        vooSh += vooSh * divOn[d] / voo[i];
        Object.keys(shadow).forEach(k => { shadow[k] += shadow[k] * divOn[d] / voo[i]; });
      }
      while (ti < rows.length && rows[ti].date <= d) {
        const t = rows[ti++], cashBefore = st.cash, flow = applyTxn_(st, t);
        // A trade or dividend with a ticker moves cash, not money you put in
        if (!flow && t.symbol && st.cash !== cashBefore) trades.push([t.symbol, st.cash - cashBefore]);
        if (flow) {
          moneyIn += flow; pendingFlow += flow;
          flows.push([t.date, -flow]); totalFlows.push([t.date, -flow]);
        }
      }
      if (pendingFlow) { vooSh += pendingFlow / voo[i]; shadow[''] += pendingFlow / voo[i]; pendingFlow = 0; }
      trades.splice(0).forEach(m => {
        moves.push([d, m[0], r2(m[1])]);
        shadow[m[0]] = (shadow[m[0]] || 0) - m[1] / voo[i];
        shadow[''] += m[1] / voo[i];
      });
      let held = 0;
      Object.keys(st.shares).forEach(k => {
        if (Math.abs(st.shares[k]) > 1e-9) held += st.shares[k] * (last[k] || 0);
      });
      const inInv = moneyIn - st.cash;
      if (inInv !== prevInInv) { vooInvSh += (inInv - prevInInv) / voo[i]; prevInInv = inInv; }
      if (divOn[d]) vooInvSh += vooInvSh * divOn[d] / voo[i];
      s.dates.push(d);
      s.you.push(r2(held + st.cash)); s.inn.push(r2(moneyIn)); s.voo.push(r2(vooSh * voo[i]));
      s.youInv.push(r2(held)); s.inInv.push(r2(inInv)); s.vooInv.push(r2(vooInvSh * voo[i]));
      a._end = d; a._vooVal = vooSh * voo[i]; a._held = held; a._cash = st.cash; a._vooInv = vooInvSh * voo[i];
      a._inInv = inInv;
    }
    // Value now minus the same money in VOO, for each ticker (cash is worked out separately)
    const parts = {}, worths = {}, endVooPx = last.VOO || 0;
    Object.keys(Object.assign({}, st.shares, shadow)).filter(k => k).forEach(k => {
      const worth = Math.abs(st.shares[k] || 0) > 1e-9 ? st.shares[k] * (last[k] || 0) : 0;
      parts[k] = worth - (shadow[k] || 0) * endVooPx;
      worths[k] = r2(worth);
    });
    if (!s.dates.length) return;
    const asof = a._end;
    const useStatement = a.value > 0 && a.valueDate === asof;
    const value = useStatement ? a.value : r2(a._held + a._cash);
    const yourFlows = flows.concat([[asof, value]]);
    const vooFlows = flows.concat([[asof, a._vooVal]]);
    const acc = {
      name: a.name, color: a.color, where: a.where || '', note: a.note || '',
      dates: s.dates, series_voo: s.voo, series_in: s.inn, series_you: s.you,
      asof: asof, net: r2(moneyIn), value: value, gain: r2(value - moneyIn),
      xirr: s.dates.length < 22 ? null : round4_(xirr_(yourFlows)), voo: round4_(a._vooVal), diff: round4_(value - a._vooVal),
      vxirr: s.dates.length < 22 ? null : round4_(xirr_(vooFlows)), valueSource: useStatement ? 'statement' : 'replay'
    };
    // Why you are ahead or behind. The parts add up to diff.
    acc.gap = { holdings: {}, cash: r2(st.cash - shadow[''] * endVooPx), statement: r2(value - (a._held + a._cash)) };
    Object.keys(parts).forEach(k => { acc.gap.holdings[k] = r2(parts[k]); });
    // Holdings you had before you started tracking: their value then, and what you paid if you said
    const owned = mine.filter(t => t.type === 'Owned' && t.symbol && t.date <= lastDate);
    if (owned.length) {
      const known = owned.filter(t => t.paid > 0);
      acc.started = { date: owned[0].date, only: owned[0].date === start,
        paid: r2(known.reduce((n, t) => n + t.paid, 0)), paidValue: r2(known.reduce((n, t) => n + t.amount, 0)),
        missing: owned.filter(t => !(t.paid > 0)).map(t => t.symbol) };
    }
    // What the page needs to work out the same parts against another ticker
    acc.why = { moves: moves, worth: worths, cash: r2(st.cash) };
    if (a.cashView) {
      const invValue = r2(value - a._cash);
      acc.series_you_inv = s.youInv; acc.series_in_inv = s.inInv; acc.series_voo_inv = s.vooInv;
      acc.inv = { value: invValue, voo: round4_(a._vooInv), net: r2(a._inInv),
        diff: r2(invValue - a._vooInv), cash: r2(a._cash) };
    }
    Object.assign(acc, currentState_(rows, px, lastDate, today || lastDate));
    out.accounts[a.key] = acc;
    out.order.push(a.key);
    tNet += moneyIn; tValue += value; tVoo += a._vooVal;
    a._flows = flows;
  });

  // Each account's ending value counts on its own as-of date
  const endYou = out.order.map(k => [out.accounts[k].asof, out.accounts[k].value]);
  const endVoo = out.order.map(k => [out.accounts[k].asof, out.accounts[k].voo]);
  out.total = {
    net: r2(tNet), value: r2(tValue), gain: r2(tValue - tNet),
    xirr: round4_(xirr_(totalFlows.concat(endYou))),
    voo: round4_(tVoo), diff: round4_(tValue - tVoo),
    vxirr: round4_(xirr_(totalFlows.concat(endVoo)))
  };
  out.lastPriceDate = lastDate;
  return out;
}

// Applies one transaction to { shares, cash }. Returns money you put in (negative if taken out).
function applyTxn_(st, t) {
  const amt = Number(t.amount) || 0, sh = Math.abs(Number(t.shares) || 0);
  switch (t.type) {
    case 'Buy': st.shares[t.symbol] = (st.shares[t.symbol] || 0) + sh; st.cash -= Math.abs(amt); return 0;
    case 'Sell':
      st.shares[t.symbol] = (st.shares[t.symbol] || 0) - sh; st.cash += Math.abs(amt);
      if (Math.abs(st.shares[t.symbol]) < 0.001) st.shares[t.symbol] = 0;   // sold out, drop rounding dust
      return 0;
    case 'Owned':                  // only counts here; replay splits it into a deposit and a buy
      if (!t.symbol) st.cash += amt; else st.shares[t.symbol] = (st.shares[t.symbol] || 0) + sh;
      return amt;
    case 'Split': case 'Adjustment': st.shares[t.symbol] = (st.shares[t.symbol] || 0) + (Number(t.shares) || 0); return 0;
    case 'Cash': st.cash = amt; return 0;
    case 'Deposit': case 'Withdrawal': st.cash += amt; return amt;
    default: st.cash += amt; return 0;     // Dividend, Fees, Bonus, interest, share lending
  }
}

// What one account holds after every transaction, including ones newer than the last price.
// recent: what the last two weeks changed, so the page can work out where today started.
// periods and positions: where this month (m), this year (y) and the account itself (a) started,
// and what has gone in and out since, so the page can work out each gain from live prices.
function currentState_(rows, px, lastDate, today) {
  const r2 = v => Math.round(v * 100) / 100, r6 = v => Math.round(v * 1000000) / 1000000;
  const since = new Date(Date.parse((lastDate || '2000-01-15') + 'T00:00:00Z') - 14 * 86400000).toISOString().slice(0, 10);
  const from = { m: today.slice(0, 8) + '01', y: today.slice(0, 4) + '-01-01', a: '0000-00-00' };
  const keys = Object.keys(from);
  // Last close before a date, or null
  const priceBefore = (sym, date) => {
    const col = px.close[sym] || [];
    for (let i = col.length - 1; i >= 0; i--) if (col[i] > 0 && px.dates[i] < date) return col[i];
    return null;
  };
  const st = { shares: {}, cash: 0 }, recent = [], start = {}, flows = {}, moved = {};
  const snap = k => {
    let value = st.cash;
    Object.keys(st.shares).forEach(s => { if (st.shares[s] > 0.001) value += st.shares[s] * (priceBefore(s, from[k]) || 0); });
    start[k] = { shares: Object.assign({}, st.shares), value: value };
  };
  keys.forEach(k => { flows[k] = 0; });
  rows.forEach(t => {
    keys.forEach(k => { if (!start[k] && t.date >= from[k]) snap(k); });
    const before = st.shares[t.symbol] || 0, cashBefore = st.cash;
    const flow = applyTxn_(st, t), cash = st.cash - cashBefore;
    keys.forEach(k => {
      if (t.date < from[k]) return;
      flows[k] += flow;
      if (!t.symbol) return;
      const m = moved[t.symbol] || (moved[t.symbol] = {}), x = m[k] || (m[k] = { cash: 0, bought: 0 });
      x.cash += cash;
      if (t.type === 'Buy') x.bought -= cash;
    });
    // A split changes the share count but not what you had going into the day
    if (t.date >= since) recent.push({ date: t.date, symbol: t.symbol,
      shares: t.type === 'Split' ? 0 : r6((st.shares[t.symbol] || 0) - before), cash: r2(cash), flow: r2(flow) });
  });
  keys.forEach(k => { if (!start[k]) snap(k); });
  const holdings = Object.keys(st.shares).filter(k => k && st.shares[k] > 0.001)
    .map(k => ({ symbol: k, shares: r6(st.shares[k]), close: priceBefore(k, '9999') }));
  const periods = {}, positions = {};
  keys.forEach(k => { periods[k] = { value: r2(start[k].value), flow: r2(flows[k]) }; });
  // [shares at the start, price then, cash in minus cash out since, spent on buys since]
  Object.keys(Object.assign({}, st.shares, moved)).filter(s => s).forEach(s => {
    positions[s] = {};
    keys.forEach(k => {
      const held = start[k].shares[s] > 0.001 ? start[k].shares[s] : 0, x = (moved[s] || {})[k] || { cash: 0, bought: 0 };
      positions[s][k] = [r6(held), held ? priceBefore(s, from[k]) : null, r2(x.cash), r2(x.bought)];
    });
  });
  return { holdings: holdings, cash: r2(st.cash), recent: recent, lastTxn: rows[rows.length - 1].date,
    periods: periods, positions: positions };
}

// ---- Checking against a statement -----------------------------------------
// POST {action: 'asof', account: 'IRA', date: '2026-11-30', token}  Always reads the Sheet again.
// Returns { asof: { holdings: [{symbol, shares}], cash, rows: [{date, type, symbol, shares, amount}] } }
function asOf_(account, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return { error: 'Enter a real date.' };
  let input;
  try { input = readPortfolio_(); } catch (err) { return { error: String(err.message || err) }; }
  if (!input.accts.some(a => a.key === account)) return { error: 'Pick an account.' };
  return { asof: stateAsOf_(input.txns.filter(t => t.account === account), date) };
}

// No Google services. rows: one account's transactions, oldest first. Includes the date itself.
function stateAsOf_(rows, date) {
  const st = { shares: {}, cash: 0 }, used = rows.filter(t => t.date <= date);
  used.forEach(t => applyTxn_(st, t));
  // A negative share count is kept, because it means something is wrong in the Sheet
  const holdings = Object.keys(st.shares).filter(k => k && Math.abs(st.shares[k]) > 0.000001).sort()
    .map(k => ({ symbol: k, shares: Math.round(st.shares[k] * 1000000) / 1000000 }));
  return { holdings: holdings, cash: Math.round(st.cash * 100) / 100,
    rows: used.map(t => ({ date: t.date, type: t.type, symbol: t.symbol, shares: t.shares, amount: t.amount })) };
}

// ---- Adding transactions from the page ------------------------------------
// Money direction by type. The page sends positive amounts and the sign is set here.
const TXN_SIGN = { 'Buy': -1, 'Sell': 1, 'Deposit': 1, 'Withdrawal': -1, 'Dividend': 1, 'Fees': -1,
  'Bonus': 1, 'Cash sweep payment': 1, 'Share lending': 1, 'Owned': 1 };

// No Google services, so it can be tested outside the Sheet. Returns { txn } or { error }.
// asof is the last day with prices. What you already own is dated there, whatever the page sends.
function checkTxn_(t, accountKeys, txns, today, asof) {
  const account = String(t.account || ''), type = String(t.type || ''), owned = type === 'Owned';
  const date = owned ? String(asof || '') : String(t.date || '');
  const symbol = String(t.symbol || '').trim().toUpperCase();
  const trade = type === 'Buy' || type === 'Sell';
  if (accountKeys.indexOf(account) < 0) return { error: 'Pick an account.' };
  if (!TXN_SIGN.hasOwnProperty(type)) return { error: 'Pick a type.' };
  const ms = Date.parse(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date ||
      date < '2000-01-01') return { error: 'Enter a real date.' };
  if (date > today) return { error: 'The date is in the future.' };
  if (symbol && !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) return { error: 'Check the ticker.' };
  if (trade && !symbol) return { error: 'Enter the ticker.' };
  const holding = owned && !!symbol;      // its value is filled in from the price, not typed
  const amount = holding ? 0 : Number(t.amount), shares = trade || holding ? Number(t.shares) : null;
  if (!holding && (!(amount > 0) || !isFinite(amount))) return { error: 'Enter an amount above 0.' };
  if ((trade || holding) && (!(shares > 0) || !isFinite(shares))) return { error: 'Enter the number of shares.' };
  const price = Number(t.price) || 0;
  if (price < 0 || !isFinite(price)) return { error: 'Check the average price.' };
  if (type === 'Sell') {
    const st = { shares: {}, cash: 0 };
    txns.filter(x => x.account === account).forEach(x => applyTxn_(st, x));
    const held = st.shares[symbol] || 0;
    if (shares > held + 0.001) return { error: 'This account holds ' + Math.round(held * 1000000) / 1000000 + ' shares of ' + symbol + '.' };
  }
  return { txn: { account: account, date: date, type: type,
    symbol: trade || owned || type === 'Dividend' || type === 'Fees' ? symbol : '', shares: shares,
    paid: holding && price > 0 ? Math.round(price * shares * 100) / 100 : null,
    amount: TXN_SIGN[type] * Math.round(amount * 100) / 100,
    // No leading = + - @, so a note can never turn into a formula
    note: String(t.note || '').replace(/^[\s=+\-@]+/, '').slice(0, 200) } };
}

function sameTxn_(a, b) {
  return a.account === b.account && a.date === b.date && a.type === b.type && a.symbol === b.symbol &&
    Math.abs((Number(a.shares) || 0) - (Number(b.shares) || 0)) < 0.000001 && Math.abs(a.amount - b.amount) < 0.005;
}

// The close on the last day with prices: from the Sheet, or from Yahoo for a new ticker
function closeOn_(px, symbol, day) {
  const i = px.dates.indexOf(day), col = px.close[symbol];
  if (col && col[i] > 0) return col[i];
  const from = new Date(Date.parse(day + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
  const got = history_(symbol, from, day);
  if (got.error) return null;
  for (let k = got.dates.length - 1; k >= 0; k--) if (got.dates[k] <= day) return got.close[k];
  return null;
}

// Adds an account with a nickname. Never ask for or store an account number.
function addAccount_(body) {
  let input;
  try { input = readPortfolio_(); } catch (err) { return { error: String(err.message || err) }; }
  const name = String(body.name || '').replace(/^[\s=+\-@]+/, '').trim().slice(0, 40);
  if (!name) return { error: 'Give the account a name.' };
  if (/\d{5,}/.test(name)) return { error: 'Use a nickname, not an account number.' };
  if (input.accts.some(a => a.name.toLowerCase() === name.toLowerCase())) return { error: 'There is already an account with that name.' };
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color)) ? String(body.color) : '#4a4af0';
  let n = 1;
  while (input.accts.some(a => a.key === 'acct' + n)) n++;
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PF.accounts);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 1);
  sh.getRange(row, 1, 1, 4).setValues([['acct' + n, name, '', color]]);
  cacheDelBig_(CacheService.getScriptCache(), 'pf12');
  return { ok: true, key: 'acct' + n };
}

function addTxn_(body) {
  let input;
  try {
    input = readPortfolio_();
    // A new Sheet has no prices yet
    if (!lastPriceDay_(input.px)) { updatePortfolioPrices(); SpreadsheetApp.flush(); input = readPortfolio_(); }
  } catch (err) { return { error: String(err.message || err) }; }
  const today = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd');
  const asof = lastPriceDay_(input.px);
  const checked = checkTxn_(body.txn || {}, input.accts.map(a => a.key), input.txns, today, asof);
  if (checked.error) return checked;
  const t = checked.txn;
  if (t.type === 'Owned' && t.symbol) {
    const close = closeOn_(input.px, t.symbol, asof);
    if (!(close > 0)) return { error: 'No price found for ' + t.symbol + '. Check the ticker.' };
    t.amount = Math.round(close * t.shares * 100) / 100;
  }
  if (!body.force && input.txns.some(x => sameTxn_(x, t))) return { duplicate: true };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PF.txns);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 1);
  sh.getRange(row, 2).setNumberFormat('yyyy-mm-dd');
  if (sh.getMaxColumns() < 8) sh.insertColumnsAfter(sh.getMaxColumns(), 8 - sh.getMaxColumns());
  if (!sh.getRange(1, 8).getValue()) sh.getRange(1, 8).setValue('Paid');
  sh.getRange(row, 1, 1, 8).setValues([[t.account, t.date, t.type, t.symbol, t.shares === null ? '' : t.shares, t.amount, t.note,
    t.paid === null ? '' : t.paid]]);
  PropertiesService.getScriptProperties().setProperty('LAST_ADD', JSON.stringify(t));
  cacheDelBig_(CacheService.getScriptCache(), 'pf12');
  let warning = '';
  // A new ticker or a back-dated trade needs prices now, not tomorrow morning
  if (t.type === 'Buy' || t.type === 'Sell' || t.type === 'Owned' || t.date < input.px.dates[0]) {
    try { SpreadsheetApp.flush(); updatePortfolioPrices(); }
    catch (err) { warning = 'Prices did not update. They will try again tomorrow morning.'; }
  }
  return { ok: true, warning: warning };
}

// Removes the last row added from the page, and only that one.
function undoTxn_() {
  const props = PropertiesService.getScriptProperties(), saved = props.getProperty('LAST_ADD');
  if (!saved) return { error: 'Nothing to undo.' };
  const last = JSON.parse(saved);
  let input;
  try { input = readPortfolio_(); } catch (err) { return { error: String(err.message || err) }; }
  const found = input.txns.filter(x => sameTxn_(x, last) && x.note === last.note).sort((a, b) => b.i - a.i)[0];
  if (!found) return { error: 'That row is no longer in the Sheet as it was added. Edit the Sheet directly.' };
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PF.txns).deleteRow(found.i + 2);
  props.deleteProperty('LAST_ADD');
  cacheDelBig_(CacheService.getScriptCache(), 'pf12');
  return { ok: true };
}

// Row numbers (into dates) where shares of one symbol were held but the price is blank.
// moves: that symbol's buys, sells, splits and adjustments. All accounts count together.
function heldWithoutPrice_(moves, dates, prices) {
  const byAccount = {}, out = [];
  let i = 0;
  const sorted = moves.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i);
  dates.forEach((d, row) => {
    while (i < sorted.length && sorted[i].date <= d) {
      const t = sorted[i++], sh = Number(t.shares) || 0;
      byAccount[t.account] = (byAccount[t.account] || 0) +
        (t.type === 'Buy' ? Math.abs(sh) : t.type === 'Sell' ? -Math.abs(sh) : sh);
    }
    const held = Object.keys(byAccount).some(k => byAccount[k] > 0.001);
    if (held && !(Number(prices[row]) > 0)) out.push(row);
  });
  return out;
}

function round4_(v) { return v == null || !isFinite(v) ? null : Math.round(v * 10000) / 10000; }

// Money-weighted annual return. flows: [[yyyy-mm-dd, amount]], money you put in is negative.
function xirr_(flows) {
  const f = flows.filter(x => x[1]).map(x => [Date.parse(x[0] + 'T00:00:00Z') / 86400000, x[1]]);
  if (f.length < 2) return null;
  const t0 = Math.min.apply(null, f.map(x => x[0]));
  const npv = r => f.reduce((s, x) => s + x[1] / Math.pow(1 + r, (x[0] - t0) / 365), 0);
  let lo = -0.9999, hi = 100, flo = npv(lo), fhi = npv(hi);
  if (flo * fhi > 0) return null;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

// ---- Request helpers -------------------------------------------------------
function authorized_(token) {
  const saved = PropertiesService.getScriptProperties().getProperty('TOKEN');
  return !!saved && token === saved;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
