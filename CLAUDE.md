# CLAUDE.md — Agent context for running the CyberAB member scraper

This project scrapes the member directory at **cyberab.org** in two phases using
Playwright (headless Chromium). This file is the operational runbook — follow it to
reproduce a full scrape. For the user-facing feature list see `README.md`.

## What it does

Harvests every member from a CyberAB catalog listing and extracts contact data
(name, email, phone, website, address). A full run of `typeId=5` yields ~1,800–1,900
listings. Output lands in `scraped-data/members.json` and `scraped-data/members.csv`.

## Environment setup (IMPORTANT)

`node` is **not on the default PATH** in this environment — it lives under nvm.
Prefix every command with the PATH export, or the shell will report `command not found: node`:

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.5/bin:$PATH"
```

Playwright's Chromium is already installed in the system cache
(`~/Library/Caches/ms-playwright`). If a fresh machine errors with a missing
browser, run `npx playwright install chromium` from this directory.

Dependencies: `npm install` (only `playwright` + `dotenv`).

## The target URL

Both phases are hardcoded to this catalog template (see `BASE_URL` in the collect scripts):

```
https://cyberab.org/Catalog#!/c/s/Results/Format/list/Page/{PAGE}/Size/9/Sort/NameAscending?typeId=5
```

- It's a **hash-routed SPA** (`#!/...`), so a plain HTTP GET won't work — you need a real browser, hence Playwright.
- `typeId=5` selects the member category. **To scrape a different category, change `typeId`** in the `BASE_URL` of `collect-urls-parallel.js` (and `collect-urls.js`).
- `Size/9` = 9 results per page. Total pages = ceil(total_results / 9).

## How to run a full scrape

### Phase 1 — collect member detail URLs

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.5/bin:$PATH"
node collect-urls-parallel.js --browsers=4 --total-pages=<N> --headless
```

Paginates the catalog, clicks each result card, and reads the `/Member/CCP-...`
detail link. Writes `collected-urls/all-member-urls.json`.

**GOTCHA — always pass `--total-pages` explicitly.** Auto-detection
(`detectTotalPages`) falls back to a binary search capped at **page 200**
(`high = 200` in `collect-urls-parallel.js`). At 9 results/page that silently
misses anything past ~1,800 results. Compute `N = ceil(total_results / 9)` from
the catalog's result count and pass it. (e.g. 1,899 results → `--total-pages=211`.)

Note: the catalog contains some **duplicate listings**, so unique URLs collected
will be a bit lower than `total_results` (e.g. 1,899 raw → 1,849 unique; the script
de-dupes via a `Set`). Runtime ≈ 6 min for 211 pages with 4 browsers.

### Phase 2 — extract member data

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.5/bin:$PATH"
node scrape-members.js --workers=2 --headless --delay=2000
```

Visits each URL, DOM-scrapes the fields, and writes `scraped-data/members.json`
(+ `scrape-progress.json`). Saves progress continuously. Runtime ≈ 55 min for
~1,850 members with 2 workers.

- **2 workers + `--delay=2000` is the proven safe config** — a full run completed
  with **zero rate-limiting** (no 403s) on the local IP. Don't crank workers higher
  on a local IP without watching for 403s.
- `--resume` skips URLs already in `scrape-progress.json` — use it to continue an
  interrupted run.

### Generate the CSV

```bash
node json-to-csv.js   # reads scraped-data/members.json → scraped-data/members.csv
```

## Rate limiting & the Browserbase fallback

`scrape-members.js` detects HTTP 403 as rate-limiting and applies exponential
backoff (delay × 2^retries, capped 15s, 3 retries) plus an adaptive base delay.
The local 2-worker run did **not** trip this at all.

If a future run gets throttled hard, switch to the cloud variant, which routes each
worker through a unique IP via Browserbase:

```bash
node scrape-members-browserbase.js --workers=8 --resume          # free tier
node scrape-members-browserbase.js --workers=8 --proxies --resume # paid, rotating proxy IPs
```

Requires `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID` in `.env`
(**gitignored — never commit `.env`**).

## Retrying failed records

A full run typically leaves a handful (~11) of transient failures — pages where the
`h1` selector times out (slow/odd-loading profiles), NOT rate limits. They're stored
in `members.json` as records with an `error` field and no contact data.

To retry only the failures: drop them from `scrape-progress.json` (filter out members
whose `url` is in the error set, from both `members` and `processedUrls`), then re-run
Phase 2 with `--resume`. Note some profiles fail repeatedly and may just be broken —
it's fine to leave a few missing.

## Known data caveats (don't "fix" silently)

- **Use the `address` field, not `addressParts`.** The `street`/`cityStateZip`/`country`
  split is misaligned on multi-line addresses (e.g. "Suite 100" lands in the wrong key).
  The joined `address` string is correct.
- **The `company` field is junk** — its selector grabs the wrong element (often "Contact Us").
  Ignore it.
- Reliable fields: **name, email, phone, website, address.**

## File map

| File | Role |
|------|------|
| `collect-urls-parallel.js` | Phase 1, multi-browser URL collector (primary) |
| `collect-urls.js` | Phase 1, single-browser collector with `--start`/`--end` page ranges |
| `scrape-members.js` | Phase 2, local detail-page extractor (primary) |
| `scrape-members-browserbase.js` | Phase 2 variant on Browserbase cloud browsers |
| `json-to-csv.js` | Converts `members.json` → `members.csv` |
| `collected-urls/all-member-urls.json` | Phase 1 output (deduped URL list) |
| `scraped-data/members.json` / `.csv` | Final data |
| `scraped-data/scrape-progress.json` | Resume state for Phase 2 |
