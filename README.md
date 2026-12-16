# Trixie Tracker

A personal investment tracker that answers one question: **am I ahead of or behind putting the same money in VOO, and why?**

It is a personal project.

**[Try the demo](https://okamotosd.github.io/trixie-tracker-public/):** My investments with made-up accounts and sample prices. The market pages need the Cloudflare Worker, so they are not in the demo.

## What it does
- Replays your own buys, sells and deposits against VOO, an S&P 500 fund, on the same dates.
- Splits the difference into one line per holding, plus cash.
- Compares with another ticker instead, such as QQQM or VTI.
- Flags holdings that cross limits you set (Needs a look): one stock too large, too little outside the US, below the 200-day average, or at an analyst target.
- Looks up stocks, funds and indexes, compares them with an index and keeps a watchlist.
- Explains its formulas in a searchable guide (`site/guide.html`).

## Choices
- Keep your data in your own Google Sheet. The site stores no account data.
- Run it for free: static pages, one Cloudflare Worker and Apps Script.
- State facts, not advice. There is no score and no buy or sell suggestion.
- Label estimates as estimates.

## How it fits together
| Part | Job |
|---|---|
| `site/` | Web pages. My investments shows made-up accounts until a Sheet is connected |
| `worker/index.js` | Cloudflare Worker: serves the pages and fetches market data |
| `docs/` | The demo, generated for GitHub Pages |
| `apps-script/Code.gs` | Runs inside your Google Sheet and does the account math |
| `tests/` | Checks the account math on made-up numbers: `node --test` |

## Limits
- Market data comes from Yahoo Finance's unofficial feeds. It can break without notice and is for personal use only. Anything beyond that needs a licensed data provider.
- One token protects the Sheet's web app. That suits a household, not the public.
- Transactions are typed in. There is no bank or broker connection.

Chart.js is included under its MIT license.
