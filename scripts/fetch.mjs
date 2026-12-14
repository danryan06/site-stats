// Pull per-path daily counts from the GoatCounter API for the three sites and
// merge them into data/stats/<site>.json.
//
// Usage: GOATCOUNTER_API_KEY=... node scripts/fetch.mjs
//   BACKFILL_DAYS  days to fetch for a site with no saved data yet (default 400)
//   REFETCH_DAYS   days re-fetched on every run, so late or partial days settle (default 7)
//
// Safety:
// - The key is read only from GOATCOUNTER_API_KEY and only ever placed in the
//   Authorization header. It is never logged, and nothing from the request
//   headers is written to data/.
// - A 401 or 403 from any site stops the run before anything is written.
// - Requests are strictly sequential, at most ~2 per second (GoatCounter allows
//   4), and a 429 waits for the X-Rate-Limit-Reset the server reports.
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR, SITES, normalizePath, readJson, writeJson } from './lib.mjs';

const MIN_GAP_MS = 500;
const PATH_BATCH = 100; // /stats/hits returns at most 100 paths per request
const WINDOW_DAYS = 31;
const DAY_MS = 86400000;

const NOT_FOUND_RETRIES = 4; // waits 15s, 30s, 45s between attempts
const NOT_FOUND_WAIT_S = 15;

export class AuthError extends Error {}
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function makeClient({ key, fetchImpl = fetch, log = console.log, sleepImpl = sleep }) {
  let last = 0;
  return async function get(site, endpoint, params = {}) {
    const url = new URL(`https://${site.code}.goatcounter.com/api/v0/${endpoint}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    for (let attempt = 1; ; attempt++) {
      const wait = last + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleepImpl(wait);
      last = Date.now();
      let res;
      try {
        res = await fetchImpl(url, {
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
        });
      } catch (err) {
        if (attempt >= 5) throw new Error(`${site.code}: ${endpoint} failed: ${err.message}`);
        await sleepImpl(2000 * attempt);
        continue;
      }
      if (res.ok) return res.json();
      const body = await res.text().catch(() => '');
      let message = body.slice(0, 200);
      try { message = JSON.parse(body).error || message; } catch { /* plain text */ }
      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`${site.code}.goatcounter.com returned ${res.status} for ${endpoint}: ${message}`);
      }
      if (res.status === 429 && attempt < 8) {
        const reset = Number(res.headers.get('X-Rate-Limit-Reset')) || 2;
        log(`  rate limited by ${site.code}; waiting ${reset}s`);
        await sleepImpl((reset + 1) * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < 5) {
        await sleepImpl(2000 * attempt);
        continue;
      }
      // goatcounter.com sometimes answers a valid API route with 404 "not
      // found" for a while; every endpoint we call exists, so wait and retry.
      if (res.status === 404 && attempt < NOT_FOUND_RETRIES) {
        log(`  ${site.code}: ${endpoint} returned 404; retrying in ${NOT_FOUND_WAIT_S * attempt}s`);
        await sleepImpl(NOT_FOUND_WAIT_S * attempt * 1000);
        continue;
      }
      throw new ApiError(`${site.code}: ${endpoint} returned ${res.status}: ${message}`, res.status);
    }
  };
}

const day = date => date.toISOString().slice(0, 10);
const startOfDayUTC = date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export async function listPaths(get, site) {
  const paths = [];
  let after = null;
  for (;;) {
    const params = { limit: 200 };
    if (after !== null) params.after = after;
    const res = await get(site, 'paths', params);
    paths.push(...(res.paths || []));
    if (!res.more || !res.paths || !res.paths.length) return paths;
    after = res.paths[res.paths.length - 1].id;
  }
}

// Fallback when /paths keeps failing: find every path with views in
// [start, end) through /stats/hits itself, paging with exclude_paths.
export async function listPathsFromHits(get, site, start, end) {
  const found = new Map();
  for (let from = start; from < end; from = new Date(from.getTime() + WINDOW_DAYS * DAY_MS)) {
    const to = new Date(Math.min(end.getTime(), from.getTime() + WINDOW_DAYS * DAY_MS));
    const seen = new Set();
    for (let more = true; more;) {
      const params = {
        start: from.toISOString().replace('.000Z', 'Z'),
        end: to.toISOString().replace('.000Z', 'Z'),
        limit: PATH_BATCH
      };
      if (seen.size) params.exclude_paths = [...seen].join(',');
      const res = await get(site, 'stats/hits', params);
      const hits = (res.hits || []).filter(hit => !seen.has(hit.path_id));
      for (const hit of hits) {
        seen.add(hit.path_id);
        if (!found.has(hit.path_id)) found.set(hit.path_id, { id: hit.path_id, path: hit.path, title: hit.title, event: hit.event });
      }
      more = !!res.more && hits.length > 0;
    }
  }
  return [...found.values()];
}

// Daily counts for every path in [start, end), as { path: { e, t, d: { day: n } } }.
export async function fetchRange(get, site, paths, start, end) {
  const out = {};
  for (let from = start; from < end; from = new Date(from.getTime() + WINDOW_DAYS * DAY_MS)) {
    const to = new Date(Math.min(end.getTime(), from.getTime() + WINDOW_DAYS * DAY_MS));
    for (let i = 0; i < paths.length; i += PATH_BATCH) {
      const ids = paths.slice(i, i + PATH_BATCH).map(p => p.id);
      const res = await get(site, 'stats/hits', {
        start: from.toISOString().replace('.000Z', 'Z'),
        end: to.toISOString().replace('.000Z', 'Z'),
        include_paths: ids.join(','),
        limit: PATH_BATCH,
        group: 'day'
      });
      for (const hit of res.hits || []) {
        const key = normalizePath(hit.path);
        const entry = (out[key] = out[key] || { e: !!hit.event, t: hit.title || '', d: {} });
        for (const stat of hit.stats || []) {
          if (stat.daily > 0) entry.d[stat.day] = (entry.d[stat.day] || 0) + stat.daily;
        }
      }
    }
  }
  return out;
}

// Replace every day in [fromDay, toDay] with the fresh numbers; keep older days.
export function merge(stored, fresh, fromDay, toDay) {
  const paths = {};
  for (const [raw, entry] of Object.entries(stored.paths || {})) {
    const p = normalizePath(raw); // older files saved "/ap/page/..." keys
    const d = Object.fromEntries(Object.entries(entry.d).filter(([k]) => k < fromDay || k > toDay));
    const prev = paths[p];
    if (prev) for (const [k, n] of Object.entries(d)) prev.d[k] = (prev.d[k] || 0) + n;
    else paths[p] = { ...entry, d };
  }
  for (const [p, entry] of Object.entries(fresh)) {
    const old = paths[p] || { e: entry.e, t: entry.t, d: {} };
    paths[p] = { e: entry.e, t: entry.t || old.t, d: { ...old.d, ...entry.d } };
  }
  for (const [p, entry] of Object.entries(paths)) {
    if (!Object.keys(entry.d).length) delete paths[p];
  }
  const days = Object.values(paths).flatMap(e => Object.keys(e.d)).sort();
  const first = [stored.first_day, fromDay].filter(Boolean).sort()[0];
  return { first_day: first, last_day: toDay, paths, days_with_data: new Set(days).size };
}

export async function collect({ key, now = new Date(), backfillDays = 400, refetchDays = 7, get, log = console.log, dataDir = DATA_DIR }) {
  if (!key) throw new AuthError('GOATCOUNTER_API_KEY is not set');
  get = get || makeClient({ key, log });
  const results = [];
  for (const site of SITES) {
    const file = path.join(dataDir, 'stats', `${site.key}.json`);
    const stored = fs.existsSync(file) ? readJson(file) : {};
    const today = startOfDayUTC(now);
    const start = stored.last_day
      ? new Date(Date.parse(stored.last_day) - refetchDays * DAY_MS)
      : new Date(today.getTime() - backfillDays * DAY_MS);
    const end = new Date(Math.floor(now.getTime() / 3600000) * 3600000); // rounded to the hour, as the API asks
    log(`${site.code}: listing paths`);
    let paths;
    try {
      paths = await listPaths(get, site);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      log(`  ${err.message}; listing paths through stats/hits instead`);
      paths = await listPathsFromHits(get, site, start, end);
    }
    log(`${site.code}: ${paths.length} paths; fetching ${day(start)} .. ${day(end)}`);
    const fresh = await fetchRange(get, site, paths, start, end);
    const merged = merge(stored, fresh, day(start), day(now));
    results.push({ site, file, data: { site: site.key, code: site.code, ...merged } });
  }
  // Only write once every site succeeded (an AuthError above aborts the whole run).
  const updated = now.toISOString();
  for (const r of results) writeJson(r.file, { ...r.data, updated });
  writeJson(path.join(dataDir, 'meta.json'), {
    updated,
    sites: Object.fromEntries(results.map(r => [r.site.key, {
      code: r.site.code,
      name: r.site.name,
      first_day: r.data.first_day,
      last_day: r.data.last_day,
      paths: Object.keys(r.data.paths).length
    }]))
  });
  return results;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  collect({
    key: process.env.GOATCOUNTER_API_KEY,
    backfillDays: Number(process.env.BACKFILL_DAYS) || 400,
    refetchDays: Number(process.env.REFETCH_DAYS) || 7
  }).then(results => {
    for (const r of results) console.log(`${r.site.code}: ${Object.keys(r.data.paths).length} paths with views, ${r.data.first_day} .. ${r.data.last_day}`);
  }).catch(err => {
    if (err instanceof AuthError) {
      console.error(`STOPPED: ${err.message}`);
      console.error('Check that the API key exists for this site and has "read statistics" permission. Nothing was written.');
    } else {
      console.error(err.message);
    }
    process.exit(1);
  });
}
