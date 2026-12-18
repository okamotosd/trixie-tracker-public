// A stand-in for the Google Sheet and the Apps Script services Code.gs uses. Made-up prices.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function fakeSheet(today = '2026-12-14') {
  const code = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
  const tabs = {
    'Portfolio Accounts': [['Key', 'Name', 'Where', 'Color', 'Values through', 'Statement value', 'Statement date', 'Cash view', 'Note', 'Estimated']],
    'Portfolio Txns': [['Account', 'Date', 'Type', 'Symbol', 'Shares', 'Amount', 'Note']],
    'Portfolio Prices': [['Date', 'VOO']],
    'Portfolio VOO Dividends': [['Ex-date', 'Per share']]
  };
  const sheet = rows => ({
    getDataRange: () => ({ getValues: () => {
      const width = Math.max(...rows.map(r => r.length));
      return rows.map(r => Array.from({ length: width }, (_, i) => r[i] ?? ''));
    } }),
    getLastRow: () => rows.length,
    getMaxRows: () => 100000, getMaxColumns: () => 100,
    insertRowsAfter() {}, insertColumnsAfter() {}, clearContents: () => { rows.length = 0; },
    deleteRow: n => rows.splice(n - 1, 1),
    getRange: (r, c, nr = 1, nc = 1) => ({
      setNumberFormat() {},
      getValue: () => rows[r - 1]?.[c - 1] ?? '',
      setValue: v => { (rows[r - 1] ||= [])[c - 1] = v; },
      setValues: vals => {
        assert(vals.length === nr && vals.every(v => v.length === nc), 'range size does not match the values');
        vals.forEach((line, i) => line.forEach((v, j) => { (rows[r - 1 + i] ||= [])[c - 1 + j] = v; }));
      }
    })
  });
  const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
  const logs = [];
  const store = new Map(), props = new Map([['TOKEN', 't']]);
  const cache = { get: k => store.get(k) ?? null, put: (k, v) => store.set(k, v), remove: k => store.delete(k),
    putAll: o => Object.entries(o).forEach(([k, v]) => store.set(k, v)),
    getAll: keys => Object.fromEntries(keys.filter(k => store.has(k)).map(k => [k, store.get(k)])),
    removeAll: keys => keys.forEach(k => store.delete(k)) };
  const gs = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSpreadsheetTimeZone: () => 'America/New_York',
      getSheetByName: n => tabs[n] ? sheet(tabs[n]) : null, insertSheet: n => sheet(tabs[n] = [[]]) }), flush() {} },
    CacheService: { getScriptCache: () => cache },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k) ?? null,
      setProperty: (k, v) => props.set(k, v), deleteProperty: k => props.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: {}, createTextOutput: s => ({ text: s, setMimeType() { return this; } }) },
    Utilities: { formatDate: d => {
      const day = new Date(d).toISOString().slice(0, 10);
      // The script asks for today with new Date()
      return Math.abs(new Date(d) - Date.now()) < 5000 ? today
        : Math.abs(new Date(d) - (Date.now() - 86400000)) < 5000 ? shift(today, -1) : day;
    } },
    UrlFetchApp: { fetch() { throw new Error('no network here'); } },
    Logger: { log: m => logs.push(String(m)) }
  });
  const shift = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  vm.runInContext(code, gs);
  const BASE = { VOO: 500, AAA: 80 };
  const price = (sym, day) => Math.round((BASE[sym] + (Date.parse(day) / 86400000 % 37)) * 100) / 100;
  gs.history_ = (sym, start, end) => {
    if (!BASE[sym]) return { error: 'No data for ' + sym };
    const dates = [];
    for (let d = start; d <= end && d < today; d = shift(d, 1))
      if (![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) dates.push(d);
    return { dates, close: dates.map(d => price(sym, d)) };
  };
  gs.fetchDividends_ = () => ({ dates: [], amt: [] });
  gs.fetchSplits_ = () => ({ list: [] });
  gs.yahooProfile_ = () => null;
  const lastDay = () => tabs['Portfolio Prices'].at(-1)[0];
  return {
    tabs, logs, gs,
    post: body => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ token: 't', ...body }) } }).text),
    close: sym => price(sym, lastDay()),
    firstPriceDay: () => tabs['Portfolio Prices'][1][0]
  };
}
