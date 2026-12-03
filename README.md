# site-stats (private)

Usage dashboard for [apcomparison.com](https://apcomparison.com),
[antennacomparison.com](https://antennacomparison.com) and
[switchcomparison.com](https://switchcomparison.com), built from GoatCounter.

**Keep this repository private.** It holds the collected stats; the sites' own repos are public.

## What's here

| Path | What |
|---|---|
| `.github/workflows/collect.yml` | Daily (04:23 UTC) + manual run: builds the catalog, pulls GoatCounter stats, commits `data/` |
| `scripts/catalog.mjs` | Every page, device and section path the sites can send, from their public data files |
| `scripts/fetch.mjs` | GoatCounter API v0 → `data/stats/<site>.json` (per-path daily counts) |
| `scripts/lib.mjs` | Site list and `slug()` (must match `usage.js` on the sites) |
| `data/` | Saved JSON: `catalog.json`, `meta.json`, `stats/ap.json`, `stats/antenna.json`, `stats/switch.json` |
| `dashboard/` | Static page that reads `data/` only |

## One-time setup

1. Create the private repo `danryan06/site-stats` and push this branch.
2. In GoatCounter (any of the three sites → Settings → API), create a key with **Read statistics**
   permission. One key belongs to your user and works on all three sites.
3. Repo → Settings → Secrets and variables → Actions → New repository secret:
   `GOATCOUNTER_API_KEY`.
4. Actions → **Collect stats** → Run workflow. The first run back-fills 400 days (about 5–10
   minutes, throttled); later runs re-fetch the last 7 days.

If any site answers 401 or 403, the run stops with `STOPPED: <site> returned 401/403 …` and
writes nothing. Check the key's permissions rather than working around it.

## Viewing the dashboard

```bash
git pull
```

```bash
npm run dashboard
```

Then open http://127.0.0.1:8765/dashboard/ (it must be served over HTTP; `file://` can't load
the JSON). To preview the layout without real data: `npm run sample`, then open
http://127.0.0.1:8765/dashboard/?data=sample.

Panels: date range (7/30/90 days/all), daily page views per site, top devices with vendor split,
section usage (opens, % of all device views, % of views of devices that have the section),
never/rarely viewed devices, sections and pages (from the catalog, so zero-view items show), and
unmatched paths (recorded but not in the catalog: slug bugs, renamed models, pre-change raw URLs).

## Hosting (Cloudflare Workers static assets + Access)

Cloudflare Workers serves the repo root as static assets (`wrangler.jsonc`; `.assetsignore` leaves out scripts, tests and config). No build command; deploy command `npx wrangler deploy`.
`_redirects` sends `/` to `/dashboard/`, and `_headers` marks every page `noindex`. Cloudflare
Access must protect both the production host and preview deployments, so only you can open it.
Each daily data commit redeploys automatically.

## Data and privacy

- The API key is read only from `GOATCOUNTER_API_KEY` (the Actions secret, or your shell
  locally), is sent only in the `Authorization` header, and is never logged or saved. The
  dashboard never sees it.
- Saved JSON contains only what GoatCounter reports per path: path, title, event flag and daily
  counts. No visitor-level data exists to save.
- GoatCounter's count endpoint is public, so anyone can send made-up paths; they show up under
  "Unmatched paths". The dashboard renders every path and title as plain text.
- Requests are sequential (≤ 2/s, GoatCounter allows 4/s) and a 429 waits for the
  `X-Rate-Limit-Reset` the server sends.

## Counting rules

GoatCounter counts each path once per visit. The path scheme and section lists are documented in
each site repo's `tracking.md`; `scripts/catalog.mjs` (`PAGES`, `SECTIONS` and the
`*Devices()` rules) must stay in step with them.

## Development

```bash
npm test
```

```bash
node scripts/catalog.mjs <dir-with-the-three-site-checkouts>
```

```bash
GOATCOUNTER_API_KEY=... node scripts/fetch.mjs
```

Node 22+, no dependencies.
