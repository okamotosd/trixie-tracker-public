// Cloudflare Worker: serves site/ and a small market data helper at /api/.
// Research and Compare call /api/ instead of a Google Sheet. My investments still uses each person's Sheet.
// Source: Yahoo Finance (unofficial, no key). It can change or block without notice.
// Consumer sentiment: University of Michigan survey file, with FRED as backup.
// Optional secret FINNHUB_KEY (wrangler secret put FINNHUB_KEY) is a backup for analyst counts.
// Only fixed GET requests with plain tickers are answered, so this is not an open relay.

const UA = 'Mozilla/5.0';
const OK_SYM = /^[A-Z0-9.:^=\-]{1,20}$/;
const OK_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OK_QUERY = /^[\p{L}\p{N} .,&'^=\-]{1,40}$/u;

// The market strip on the Research tab. Edit freely: [Yahoo symbol, label].
const STRIP = [
  ['^GSPC', 'S&P 500'], ['^DJI', 'Dow Jones'], ['^IXIC', 'Nasdaq'], ['^NDX', 'Nasdaq-100'],
  ['^RUT', 'Russell 2000'], ['^TNX', '10-yr Treasury'], ['^VIX', 'VIX'], ['GC=F', 'Gold'], ['BTC-USD', 'Bitcoin']
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return json({ error: 'GET only' }, 405);
    const action = url.pathname.slice(5);
    // Time this version of the site was deployed, for the page footer. Not cached, so it is never stale.
    if (action === 'version') {
      const t = env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.timestamp;
      return json(t && !isNaN(Date.parse(t)) ? { deployed: new Date(t).toISOString() } : { error: 'no deploy time' });
    }
    const p = url.searchParams;
    if (action === 'history') return fullHistory(request, url, p.get('symbol'), ctx);
    const secs = { quotes: 60, ranges: 900, prices: 3600, dividends: 21600, analyst: 21600, sentiment: 21600, search: 86400, about: 86400, news: 900, stats: 3600, flow: 900, fees: 86400, whatif: 86400 }[action];
    if (!secs) return json({ error: 'unknown action' }, 404);

    // Cached answers are shared by everyone. The key holds only the action and its inputs.
    // Quotes are keyed by the sorted symbol list, so the order of a watchlist does not matter.
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const inputs = action === 'quotes' ? 'symbols=' + symbolList(p.get('symbols')).sort().join(',')
      : [...p.entries()].sort().map(([k, v]) => k + '=' + v).join('&');
    const key = new Request(url.origin + url.pathname + '?' + inputs);
    if (cache) {
      const hit = await cache.match(key);
      if (hit) return hit;
    }
    let out;
    try {
      if (action === 'quotes') out = await quotes(p.get('symbols'));
      else if (action === 'sentiment') out = await sentiment();
      else if (action === 'search') out = await search(p.get('q'));
      else if (action === 'stats') out = await keyStats(p.get('symbols'));
      else if (action === 'fees') out = await fundFees(p.get('symbols'));
      else if (action === 'about') out = await about(p.get('symbol'));
      else if (action === 'whatif') out = await whatif(p.get('symbol'));
      else if (action === 'news') out = await news(p.get('symbol'));
      else if (action === 'flow') out = await flowHistory(p.get('symbol'));
      else if (action === 'ranges') out = await ranges(p.get('symbol'));
      else if (action === 'prices') out = await prices(p.get('symbols'), p.get('start'), p.get('end'));
      else if (action === 'dividends') out = await dividends(p.get('symbols'), p.get('start'), p.get('end'));
      else out = await analyst(p.get('symbol'), env);
    } catch (err) {
      out = { error: 'The data source failed. Try again in a few minutes.' };
    }
    const res = json(out, 200, out.error ? 0 : secs);
    if (cache && !out.error && ctx) ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  }
};

function json(obj, status = 200, secs = 0) {
  return new Response(JSON.stringify(obj), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': secs ? 'public, max-age=' + secs : 'no-store'
  } });
}

// One formatter for every call. Making a new one per price bar ran past Cloudflare's CPU limit (error 1102).
const NY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const nyDay = ms => NY.format(new Date(ms));
const round = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n;

// Comma-separated tickers: uppercased, blanks and repeats dropped.
function symbolList(param) {
  const list = [];
  String(param || '').split(',').forEach(s => { s = s.trim().toUpperCase(); if (s && !list.includes(s)) list.push(s); });
  return list;
}
function symbols(param) {
  const list = symbolList(param);
  if (!list.length || list.length > 3) return { error: 'send 1 to 3 symbols' };
  if (list.some(s => !OK_SYM.test(s))) return { error: 'bad symbol' };
  return { list };
}
function dates(start, end) {
  return OK_DATE.test(start || '') && OK_DATE.test(end || '') && start <= end;
}

// Old Google Finance index names still work. No exchange prefix, and BRK.B is BRK-B.
// Every daily bar Yahoo has, for the past record of the monthly trend check. Passed straight through
// without reading it, because parsing decades of prices is more CPU than the free plan allows.
async function fullHistory(request, url, symbol, ctx) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return json({ error: 'bad symbol' });
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.origin + url.pathname + '?symbol=' + encodeURIComponent(sym));
  const hit = cache && await cache.match(key);
  if (hit) return hit;
  const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooSymbol(sym)) +
    '?period1=-2208988800&period2=' + Math.floor(Date.now() / 1000) + '&interval=1d', { headers: { 'User-Agent': UA } });
  if (res.status !== 200) return json({ error: 'No price history for ' + sym + '. The price source answered ' + res.status + '.' });
  const out = new Response(res.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
  if (cache && ctx) ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

function yahooSymbol(sym) {
  const idx = { 'INDEXSP:.INX': '^GSPC', 'INDEXDJX:.DJI': '^DJI', 'INDEXNASDAQ:.IXIC': '^IXIC',
    'INDEXNASDAQ:NDX': '^NDX', 'INDEXRUSSELL:RUT': '^RUT' };
  return idx[sym] || sym.replace(/^[A-Z]+:/, '').replace(/\./g, '-');
}

async function chart(sym, query) {
  const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooSymbol(sym)) + '?' + query,
    { headers: { 'User-Agent': UA } });
  if (res.status !== 200) return { code: res.status };
  let j = null;
  try { j = await res.json(); } catch (err) { /* below */ }
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  return r ? { r } : { code: 'empty' };
}
const period = (start, end) => {
  const s = start.split('-').map(Number), e = end.split('-').map(Number);
  return 'period1=' + Math.floor(Date.UTC(s[0], s[1] - 1, s[2]) / 1000) + '&period2=' + (Math.floor(Date.UTC(e[0], e[1] - 1, e[2]) / 1000) + 86400);
};

// Money Flow Index over the last 14 trading days: of the dollars traded, the share on days the typical price
// (high, low, close average) rose. Null without 15 priced days, or when any of the last 14 has no volume.
function moneyFlow(q) {
  const bars = [];
  for (let i = q.close.length - 1; i >= 0 && bars.length < 15; i--) {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if (h > 0 && l > 0 && c > 0) bars.unshift([(h + l + c) / 3, q.volume && q.volume[i]]);
  }
  return flowAt(bars, bars.length - 1);
}

// The reading on day i of [typical price, volume] bars.
function flowAt(bars, i) {
  if (i < 14) return null;
  let up = 0, down = 0;
  for (let j = i - 13; j <= i; j++) {
    const [price, volume] = bars[j];
    if (!(volume > 0)) return null;
    if (price > bars[j - 1][0]) up += price * volume; else if (price < bars[j - 1][0]) down += price * volume;
  }
  return up + down > 0 ? round(100 * up / (up + down), 1) : null;
}

// Five years of daily readings for the money flow charts. Its own call, so other requests stay light.
async function flowHistory(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  if (yahooSymbol(sym).startsWith('^')) return { dates: [], flow: [] };
  // Extra days before the five years, so the first day already has 14 behind it.
  const got = await chart(sym, period(nyDay(Date.now() - 1870 * 86400000), nyDay(Date.now())) + '&interval=1d');
  const q = got.r && got.r.timestamp && got.r.indicators.quote[0];
  if (!q) return { error: 'No price data for ' + sym + '.' };
  const days = [], bars = [];
  got.r.timestamp.forEach((t, i) => {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if (h > 0 && l > 0 && c > 0) { days.push(nyDay(t * 1000)); bars.push([(h + l + c) / 3, q.volume && q.volume[i]]); }
  });
  const from = nyDay(Date.now() - 1830 * 86400000), out = { dates: [], flow: [] };
  days.forEach((day, i) => { if (day >= from) { out.dates.push(day); out.flow.push(flowAt(bars, i)); } });
  return out;
}

// Daily bars. Prices are split-adjusted, not dividend-adjusted.
async function history(sym, start, end) {
  const got = await chart(sym, period(start, end) + '&interval=1d');
  if (!got.r) return { error: 'No price data for ' + sym + '.' + (got.code && got.code !== 'empty' ? ' The price source answered ' + got.code + '.' : '') };
  const r = got.r, q = r.timestamp && r.indicators && r.indicators.quote && r.indicators.quote[0];
  if (!q) return { error: 'No price data for ' + sym + '.' };
  const out = { dates: [], high: [], low: [], close: [] };
  r.timestamp.forEach((t, i) => {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if (!(h > 0 && l > 0 && c > 0)) return;
    out.dates.push(nyDay(t * 1000)); out.high.push(round(h)); out.low.push(round(l)); out.close.push(round(c));
  });
  if (!out.dates.length) return { error: 'No price data for ' + sym + '.' };
  const now = r.meta && r.meta.regularMarketPrice;
  out.price = now > 0 ? now : out.close[out.close.length - 1];
  out.name = (r.meta && (r.meta.longName || r.meta.shortName)) || '';
  // An index's volume is a rough total, so it gets no reading.
  out.mfi = yahooSymbol(sym).startsWith('^') ? null : moneyFlow(q);
  return out;
}

async function ranges(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  const ago = days => nyDay(Date.now() - days * 86400000);
  // Five years of daily bars for the 2 and 5 year rows, plus monthly bars back to the start for Max.
  const [out, all] = await Promise.all([
    history(sym, ago(1840), ago(0)),
    chart(sym, 'period1=-2208988800&period2=' + Math.floor(Date.now() / 1000) + '&interval=1mo').catch(() => ({}))
  ]);
  if (out.error) return out;
  out.long = longRanges(out, all.r);
  // Send only about 700 days: a year to show, plus enough before it for a 200-day average.
  const from = out.dates.findIndex(d => d >= ago(700));
  ['dates', 'high', 'low', 'close'].forEach(k => { out[k] = out[k].slice(from < 0 ? -1 : from); });
  return out;
}

// High and low over 2 years, 5 years and all of Yahoo's history. "short" means the ticker is younger than the period.
function longRanges(d, monthly) {
  const end = Date.parse(d.dates[d.dates.length - 1]);
  const back = days => new Date(end - days * 86400000).toISOString().slice(0, 10);
  const over = days => {
    const from = back(days), x = { hi: -Infinity, lo: Infinity, first: '', short: d.dates[0] > back(days - 7) };
    d.dates.forEach((day, i) => {
      if (day <= from) return;
      x.first = x.first || day;
      x.hi = Math.max(x.hi, d.high[i]); x.lo = Math.min(x.lo, d.low[i]);
    });
    return x;
  };
  const out = { y2: over(730), y5: over(1826) };
  const q = monthly && monthly.timestamp && monthly.indicators.quote[0];
  if (!q) return out;
  const max = { hi: out.y5.hi, lo: out.y5.lo, first: '' };
  monthly.timestamp.forEach((t, i) => {
    if (!(q.high[i] > 0 && q.low[i] > 0)) return;
    // Noon on the bar's first day, so a daylight saving offset cannot push it into the month before.
    max.first = max.first || new Date((t + (monthly.meta.gmtoffset || 0) + 43200) * 1000).toISOString().slice(0, 10);
    max.hi = Math.max(max.hi, round(q.high[i])); max.lo = Math.min(max.lo, round(q.low[i]));
  });
  if (max.first) out.max = max;
  return out;
}

async function prices(param, start, end) {
  const s = symbols(param);
  if (s.error) return s;
  if (!dates(start, end)) return { error: 'bad dates' };
  const got = await Promise.all(s.list.map(async sym => {
    const h = await history(sym, start, end);
    return h.error ? h : { dates: h.dates, close: h.close, mfi: h.mfi };
  }));
  const series = {};
  s.list.forEach((sym, i) => { series[sym] = got[i]; });
  return { series };
}

// Ex-dividend dates and per-share amounts (split-adjusted). No dividends gives empty lists.
async function dividends(param, start, end) {
  const s = symbols(param);
  if (s.error) return s;
  if (!dates(start, end)) return { error: 'bad dates' };
  const divs = {};
  s.list.forEach(sym => { divs[sym] = null; });
  await Promise.all(s.list.map(async sym => {
    const got = await chart(sym, period(start, end) + '&interval=1d&events=div');
    if (!got.r) {
      divs[sym] = { error: got.code === 429 ? 'The dividend source is limiting requests. Try again in a few minutes.'
        : got.code === 'empty' ? 'No dividend data for ' + sym + '.' : 'The dividend source answered ' + got.code + ' for ' + sym + '.' };
      return;
    }
    const ev = got.r.events && got.r.events.dividends;
    const list = ev ? Object.values(ev) : [];
    list.sort((a, b) => a.date - b.date);
    divs[sym] = { dates: list.map(x => nyDay(x.date * 1000)), amt: list.map(x => round(x.amount, 6)) };
  }));
  return { divs };
}

// Name or ticker to matching symbols, for the suggestions under the ticker boxes.
// Listings with a dot (mostly non-US exchanges) are left out, because yahooSymbol() would turn the dot into a dash.
async function search(param) {
  const q = String(param || '').trim();
  if (!OK_QUERY.test(q)) return { results: [] };
  const res = await fetch('https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(q) + '&quotesCount=15&newsCount=0&listsCount=0',
    { headers: { 'User-Agent': UA } });
  if (res.status !== 200) return { error: 'Search answered ' + res.status + '.' };
  const j = await res.json();
  const kinds = { EQUITY: 'Stock', ETF: 'ETF', MUTUALFUND: 'Mutual fund', INDEX: 'Index', CRYPTOCURRENCY: 'Crypto' };
  const results = ((j && j.quotes) || [])
    .filter(x => kinds[x.quoteType] && OK_SYM.test(String(x.symbol || '')) && !x.symbol.includes('.') && !/\(Derivatives\)/.test(x.longname || x.shortname || ''))
    .slice(0, 8)
    .map(x => ({ sym: x.symbol, name: String(x.longname || x.shortname || ''), kind: kinds[x.quoteType], exch: String(x.exchDisp || '') }));
  return { results };
}

// Latest price, change from the previous close, year high and today's 5-minute line.
// With no symbols this is the market strip. With symbols (up to 20) it is a watchlist.
async function quotes(param) {
  const asked = symbolList(param);
  if (asked.length > 20) return { error: 'send up to 20 symbols' };
  if (asked.some(s => !OK_SYM.test(s))) return { error: 'bad symbol' };
  const wanted = asked.length ? asked.map(sym => [sym, sym]) : STRIP;
  const list = await Promise.all(wanted.map(async ([sym, label]) => {
    let got;
    try { got = await chart(sym, 'range=1d&interval=5m'); } catch (err) { got = { code: 'failed' }; }
    if (!got.r) return { sym, label, error: true, notFound: got.code === 404 };
    const m = got.r.meta || {}, q = got.r.indicators && got.r.indicators.quote && got.r.indicators.quote[0];
    const price = m.regularMarketPrice, prev = m.chartPreviousClose != null ? m.chartPreviousClose : m.previousClose;
    if (!(price > 0) || !(prev > 0)) return { sym, label, error: true };
    const spark = ((q && q.close) || []).filter(v => v > 0).map(v => round(v, 2));
    return { sym, label, name: m.shortName || m.longName || '', type: m.instrumentType || '', currency: m.currency || '',
      price: round(price, 4), prev: round(prev, 4), change: round(price - prev, 4),
      pct: round((price / prev - 1) * 100, 2), hi52: m.fiftyTwoWeekHigh > 0 ? round(Math.max(m.fiftyTwoWeekHigh, price), 4) : null,
      time: m.regularMarketTime || null, spark };
  }));
  return { quotes: list };
}

// ---- Description and news --------------------------------------------------
// What the company or fund does, in Yahoo's words. Indexes have none.
async function about(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  const res = await quoteSummary(sym, 'summaryProfile');
  if (!res) return { error: 'Could not get access to Yahoo company data.' };
  if (res.status === 404) return { text: '' };
  if (res.status !== 200) return { error: 'Yahoo company data answered ' + res.status + '.' };
  const j = await res.json();
  const r = (j && j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0]) || {}, s = r.summaryProfile || {};
  return { text: String(s.longBusinessSummary || s.description || ''), sector: String(s.sector || ''), industry: String(s.industry || '') };
}

// ---- Key stats --------------------------------------------------------------
// Fund and company figures for 1 to 3 tickers. Indexes, coins and futures come back with no stats.
async function keyStats(param) {
  const s = symbols(param);
  if (s.error) return s;
  const got = await Promise.all(s.list.map(oneStats));
  const bad = got.find(x => x.error);
  if (bad) return bad;
  const out = {};
  s.list.forEach((sym, i) => { out[sym] = got[i]; });
  return { stats: out };
}

// Kind, expense ratio and a fund's 10 biggest holdings, for My investments. No price history, so it stays cheap.
async function fundFees(param) {
  const s = symbols(param);
  if (s.error) return s;
  const got = await Promise.all(s.list.map(async sym => {
    const res = await quoteSummary(sym, 'price,fundProfile,topHoldings');
    if (!res) return { error: 'Could not get access to Yahoo company data.' };
    if (res.status === 404) return { kind: '' };
    if (res.status !== 200) return { error: 'Yahoo company data answered ' + res.status + '.' };
    const j = await res.json();
    const r = (j && j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0]) || {};
    const kind = { EQUITY: 'stock', ETF: 'fund', MUTUALFUND: 'fund' }[(r.price || {}).quoteType] || '';
    const v = ((r.fundProfile && r.fundProfile.feesExpensesInvestment) || {}).annualReportExpenseRatio;
    const expense = typeof v === 'number' ? v : v && typeof v.raw === 'number' ? v.raw : null;
    const top = ((r.topHoldings && r.topHoldings.holdings) || []).filter(h => h.symbol).slice(0, 10).map(h => {
      const w = h.holdingPercent;
      return [h.symbol, h.holdingName || h.symbol, typeof w === 'number' ? w : (w && w.raw) || 0];
    });
    return kind === 'fund' ? { kind, expense, top } : { kind };
  }));
  const bad = got.find(x => x.error);
  if (bad) return bad;
  const out = {};
  s.list.forEach((sym, i) => { out[sym] = got[i]; });
  return { fees: out };
}

async function oneStats(sym) {
  const res = await quoteSummary(sym, 'price,summaryDetail,defaultKeyStatistics,fundProfile,fundPerformance,calendarEvents');
  if (!res) return { error: 'Could not get access to Yahoo company data.' };
  if (res.status === 404) return { kind: '' };
  if (res.status !== 200) return { error: 'Yahoo company data answered ' + res.status + '.' };
  const j = await res.json();
  const r = (j && j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0]) || {};
  const price = r.price || {}, sd = r.summaryDetail || {}, ks = r.defaultKeyStatistics || {};
  const kind = { EQUITY: 'stock', ETF: 'fund', MUTUALFUND: 'fund' }[price.quoteType] || '';
  if (!kind) return { kind };
  const n = v => typeof v === 'number' ? v : v && typeof v.raw === 'number' ? v.raw : null;
  // These are calendar dates stored as UTC times, so read them in UTC.
  const day = v => n(v) ? new Date(n(v) * 1000).toISOString().slice(0, 10) : null;
  const out = { kind, avg3m: n(price.averageDailyVolume3Month), pe: n(sd.trailingPE) };

  // Eleven years of daily bars with dividends, for the last ex-date, the yield and a fund's past returns.
  const got = await chart(sym, period(nyDay(Date.now() - 4030 * 86400000), nyDay(Date.now())) + '&interval=1d&events=div').catch(() => ({}));
  if (got.r) {
    const c = got.r, today = nyDay(Date.now());
    const divs = Object.values((c.events && c.events.dividends) || {})
      .map(x => [nyDay(x.date * 1000), x.amount]).filter(x => x[0] <= today).sort();
    const now = c.meta && c.meta.regularMarketPrice, from = nyDay(Date.now() - 365 * 86400000);
    out.exDiv = divs.length ? divs[divs.length - 1][0] : null;
    out.yield = now > 0 ? divs.filter(x => x[0] > from).reduce((a, x) => a + x[1], 0) / now : null;
    if (kind === 'fund') out.returns = pastReturns(c);
    const q = c.indicators && c.indicators.quote && c.indicators.quote[0];
    out.mfi = q && q.close ? moneyFlow(q) : null;
  }

  if (kind === 'stock') {
    const e = (r.calendarEvents && r.calendarEvents.earnings) || {};
    Object.assign(out, { marketCap: n(sd.marketCap), forwardPe: n(sd.forwardPE), beta: n(sd.beta), shares: n(ks.sharesOutstanding),
      earnings: day(e.earningsDate && e.earningsDate[0]), earningsEst: !!e.isEarningsDateEstimate });
  } else {
    const fees = (r.fundProfile && r.fundProfile.feesExpensesInvestment) || {};
    const risk = r.fundPerformance && r.fundPerformance.riskOverviewStatistics && r.fundPerformance.riskOverviewStatistics.riskStatistics;
    const y3 = (risk || []).find(x => x.year === '3y') || {};
    // Yahoo sends zeros when it has no risk figures for a young fund.
    const std = n(y3.stdDev) > 0 ? n(y3.stdDev) : null;
    Object.assign(out, { expense: n(fees.annualReportExpenseRatio), nav: n(sd.navPrice), inception: day(ks.fundInceptionDate),
      beta: n(ks.beta3Year), stdDev: std, alpha: std ? n(y3.alpha) : null });
  }
  return out;
}

// Yearly returns over 1, 3, 5 and 10 years to the latest close, dividends reinvested (Yahoo's adjusted close).
// Null for a period the fund is too young for. Yahoo's own trailing returns stop at the last month end.
function pastReturns(c) {
  const adj = c.indicators && c.indicators.adjclose && c.indicators.adjclose[0] && c.indicators.adjclose[0].adjclose;
  const bars = (c.timestamp || []).map((t, i) => [nyDay(t * 1000), adj && adj[i]]).filter(x => x[1] > 0);
  if (!bars.length) return null;
  const [asOf, end] = bars[bars.length - 1], out = { asOf };
  [1, 3, 5, 10].forEach(n => {
    const from = (+asOf.slice(0, 4) - n) + asOf.slice(4);
    let start = null;
    for (const [day, v] of bars) { if (day > from) break; start = v; }
    out['y' + n] = start ? round(Math.pow(end / start, 1 / n) - 1, 6) : null;
  });
  return out;
}

// Up to 6 recent headlines. The search feed names publishers but has nothing for coins and some funds,
// so the headline feed covers those.
async function news(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  const y = yahooSymbol(sym), headers = { 'User-Agent': UA };
  const res = await fetch('https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(y) + '&quotesCount=0&newsCount=20&listsCount=0', { headers });
  let items = [];
  if (res.status === 200) {
    const j = await res.json();
    items = ((j && j.news) || []).filter(x => (x.relatedTickers || []).includes(y))
      .map(x => ({ title: String(x.title || ''), link: String(x.link || ''), source: String(x.publisher || ''), time: x.providerPublishTime || 0 }));
  }
  if (!items.length) {
    const rss = await fetch('https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(y) + '&region=US&lang=en-US', { headers });
    if (rss.status !== 200) return { error: 'The news source answered ' + rss.status + '.' };
    items = ((await rss.text()).match(/<item>[\s\S]*?<\/item>/g) || []).map(block => {
      const tag = name => xmlText((block.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>')) || [])[1]);
      return { title: tag('title'), link: tag('link'), source: '', time: Math.floor(Date.parse(tag('pubDate')) / 1000) || 0 };
    });
  }
  items = items.filter(x => x.title && /^https:\/\//.test(x.link)).sort((a, b) => b.time - a.time).slice(0, 6);
  return { items };
}

function xmlText(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return String(s || '').replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1').trim()
    .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (all, e) => {
      if (e[0] !== '#') return named[e.toLowerCase()];
      const n = /x/i.test(e[1]) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    });
}

// ---- Consumer sentiment ---------------------------------------------------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Monthly index from 1978, when the survey became monthly without gaps.
async function sentiment() {
  const sources = [
    ['umich', 'https://www.sca.isr.umich.edu/files/tbmics.csv', c => [c[1], MONTHS.indexOf(c[0]) + 1, c[2]]],
    ['fred', 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=UMCSENT&cosd=1978-01-01', c => [...String(c[0]).split('-').slice(0, 2), c[1]]]
  ];
  for (const [source, url, read] of sources) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.status !== 200) continue;
      const months = [];
      (await res.text()).split(/\r?\n/).forEach(line => {
        const [y, m, v] = read(line.split(',').map(s => s.trim()));
        if (+y >= 1978 && +m >= 1 && +v > 0) months.push([+y + '-' + String(+m).padStart(2, '0'), +v]);
      });
      months.sort();
      if (months.length > 100) return { source, months };
    } catch (err) { /* try the next source */ }
  }
  return { error: 'The sentiment sources did not answer.' };
}

// ---- Analyst targets and rating -------------------------------------------
let auth = null, authAt = 0;
async function yahooAuth(fresh) {
  if (!fresh && auth && Date.now() - authAt < 6 * 3600000) return auth;
  auth = null;
  const r1 = await fetch('https://fc.yahoo.com/', { redirect: 'manual', headers: { 'User-Agent': UA } });
  const set = typeof r1.headers.getSetCookie === 'function' ? r1.headers.getSetCookie() : [r1.headers.get('set-cookie') || ''];
  const cookie = set.map(c => String(c).split(';')[0]).filter(Boolean).join('; ');
  if (!cookie) return null;
  const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, 'Cookie': cookie } });
  const crumb = (await r2.text()).trim();
  if (r2.status !== 200 || !crumb || crumb.length > 40 || /[<{ ]/.test(crumb)) return null;
  auth = { cookie, crumb }; authAt = Date.now();
  return auth;
}

async function analyst(symbol, env) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  let out = await yahooAnalyst(sym);
  if (out.error && env && env.FINNHUB_KEY) {
    const fh = await finnhub(sym, env.FINNHUB_KEY);
    if (fh.ratings && fh.ratings.length) out = { ratings: fh.ratings, source: 'finnhub', note: out.error };
  }
  return out;
}

// ---- What if ----------------------------------------------------------------
// One ticker's kind, categories, expense ratio and 10 biggest holdings, so My investments can show
// a switch into something not held yet. The categories follow fundRow_ in Code.gs.
const DEVELOPED = ['Canada', 'United Kingdom', 'Ireland', 'France', 'Germany', 'Switzerland', 'Netherlands', 'Belgium',
  'Luxembourg', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Italy', 'Spain', 'Portugal', 'Austria', 'Japan', 'Australia',
  'New Zealand', 'Singapore', 'Hong Kong', 'Israel', 'South Korea', 'Bermuda'];

function categories(symbol, r) {
  const raw = v => typeof v === 'number' ? v : v && typeof v.raw === 'number' ? v.raw : null;
  const price = r.price || {}, quoteType = String(price.quoteType || '');
  const kind = { EQUITY: 'stock', ETF: 'fund', MUTUALFUND: 'fund' }[quoteType] || '';
  const out = { kind, name: String(price.longName || price.shortName || symbol).slice(0, 80), company: kind === 'stock',
    type: null, region: [0, 0, 0], size: [0, 0, 0] };
  if (kind === 'stock') {
    out.type = [100, 0, 0];
    const country = String((r.summaryProfile && r.summaryProfile.country) || '');
    if (country === 'United States') out.region = [100, 0, 0];
    else if (DEVELOPED.includes(country)) out.region = [0, 100, 0];
    else if (country && country !== 'Cayman Islands') out.region = [0, 0, 100];
    const cap = raw(price.marketCap);
    if (cap > 0) out.size = cap >= 1e10 ? [100, 0, 0] : cap >= 2e9 ? [0, 100, 0] : [0, 0, 100];
    return out;
  }
  if (kind !== 'fund') return out;
  const profile = r.fundProfile || {}, th = r.topHoldings || {};
  const expense = raw((profile.feesExpensesInvestment || {}).annualReportExpenseRatio);
  out.expense = expense;
  out.top = (th.holdings || []).filter(h => h.symbol).slice(0, 10)
    .map(h => [h.symbol, h.holdingName || h.symbol, raw(h.holdingPercent) || 0]);
  const cat = String(profile.categoryName || '');
  let stocks = raw(th.stockPosition), bonds = raw(th.bondPosition);
  if (!(stocks > 0) && !(bonds > 0)) {
    if (!/bond/i.test(cat)) return out;
    stocks = 0; bonds = 1;
  }
  const s = Math.min(100, Math.max(0, Math.round((stocks || 0) * 100)));
  const b = Math.min(100 - s, Math.max(0, Math.round((bonds || 0) * 100)));
  out.type = [s, b, 100 - s - b];
  if (s > 0) {
    if (/emerging/i.test(cat)) out.region = [0, 0, 100];
    else if (/^Foreign/.test(cat)) out.region = [0, 100, 0];
    else if (/^(Large|Mid-Cap|Small) (Blend|Growth|Value)$/.test(cat)) out.region = [100, 0, 0];
    if (/Small\/Mid/.test(cat)) out.size = [0, 50, 50];
    else if (/Large/.test(cat)) out.size = [100, 0, 0];
    else if (/Mid-Cap/.test(cat)) out.size = [0, 100, 0];
    else if (/Small/.test(cat)) out.size = [0, 0, 100];
  }
  return out;
}

async function whatif(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!OK_SYM.test(sym)) return { error: 'bad symbol' };
  const res = await quoteSummary(sym, 'price,summaryProfile,topHoldings,fundProfile');
  if (!res) return { error: 'Could not get access to Yahoo company data.' };
  if (res.status === 404) return { kind: '' };
  if (res.status !== 200) return { error: 'Yahoo company data answered ' + res.status + '.' };
  const j = await res.json();
  return categories(sym, (j && j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0]) || {});
}

// quoteSummary needs a cookie and crumb. A 401 gets one fresh pair. Null means neither could be had.
async function quoteSummary(sym, modules) {
  let res = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await yahooAuth(attempt > 0);
    if (!a) return null;
    res = await fetch('https://query1.finance.yahoo.com/v10/finance/quoteSummary/' + encodeURIComponent(yahooSymbol(sym)) +
      '?modules=' + modules + '&crumb=' + encodeURIComponent(a.crumb),
      { headers: { 'User-Agent': UA, 'Cookie': a.cookie } });
    if (res.status !== 401) break;
  }
  return res;
}

async function yahooAnalyst(sym) {
  const res = await quoteSummary(sym, 'financialData,recommendationTrend,upgradeDowngradeHistory');
  if (!res) return { error: 'Could not get access to Yahoo analyst data.' };
  if (res.status === 404) return { none: true, source: 'yahoo' };
  if (res.status !== 200) return { error: 'Yahoo analyst data answered ' + res.status + '.' };
  let j;
  try { j = await res.json(); } catch (err) { return { error: 'Yahoo analyst data sent something unexpected.' }; }
  const r = j && j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0];
  if (!r) return { none: true, source: 'yahoo' };
  const raw = v => (v && typeof v.raw === 'number') ? v.raw : null;
  const fd = r.financialData || {}, out = { source: 'yahoo' };
  out.price = raw(fd.currentPrice);
  const n = raw(fd.numberOfAnalystOpinions);
  if (raw(fd.targetMeanPrice) !== null && n) {
    out.targets = { low: raw(fd.targetLowPrice), mean: raw(fd.targetMeanPrice), median: raw(fd.targetMedianPrice), high: raw(fd.targetHighPrice), n };
  }
  if (raw(fd.recommendationMean) !== null) out.rating = { mean: raw(fd.recommendationMean), key: fd.recommendationKey || '', n };
  // Periods come as 0m, -1m, ... Turn them into yyyy-MM-01 for this month and earlier (New York time).
  const [y, m] = nyDay(Date.now()).split('-').map(Number);
  out.ratings = ((r.recommendationTrend && r.recommendationTrend.trend) || []).map(t => {
    const back = -parseInt(String(t.period), 10) || 0, d = new Date(Date.UTC(y, m - 1 - back, 1));
    return { period: d.toISOString().slice(0, 7) + '-01', strongBuy: t.strongBuy || 0, buy: t.buy || 0,
      hold: t.hold || 0, sell: t.sell || 0, strongSell: t.strongSell || 0 };
  }).filter(t => t.strongBuy + t.buy + t.hold + t.sell + t.strongSell > 0);
  const hist = ((r.upgradeDowngradeHistory && r.upgradeDowngradeHistory.history) || []).slice()
    .sort((a, b) => (b.epochGradeDate || 0) - (a.epochGradeDate || 0));
  out.actions = hist.slice(0, 8).map(h => ({
    date: nyDay(h.epochGradeDate * 1000), firm: String(h.firm || ''), to: String(h.toGrade || ''), from: String(h.fromGrade || ''),
    action: String(h.action || ''), target: h.currentPriceTarget > 0 ? h.currentPriceTarget : null,
    prior: h.priorPriceTarget > 0 ? h.priorPriceTarget : null
  }));
  if (!out.targets && !out.rating && !out.ratings.length && !out.actions.length) out.none = true;
  return out;
}

async function finnhub(sym, key) {
  const s = sym.replace(/^[A-Z]+:/, '');
  if (!/^[A-Z0-9.\-]{1,10}$/.test(s)) return {};
  try {
    const res = await fetch('https://finnhub.io/api/v1/stock/recommendation?symbol=' + encodeURIComponent(s), { headers: { 'X-Finnhub-Token': key } });
    if (res.status !== 200) return {};
    const list = await res.json();
    if (!Array.isArray(list)) return {};
    list.sort((a, b) => String(b.period).localeCompare(String(a.period)));
    return { ratings: list.slice(0, 4) };
  } catch (err) {
    return {};
  }
}
