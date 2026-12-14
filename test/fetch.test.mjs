import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthError, collect, makeClient, merge } from '../scripts/fetch.mjs';

const KEY = 'test-key-must-never-be-saved';

// A fake GoatCounter: two paths per site, one count per day.
function fakeFetch({ status = {} } = {}) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url: String(url), auth: opts.headers.Authorization });
    const host = url.hostname.split('.')[0];
    if (status[host]) {
      return new Response(JSON.stringify({ error: 'nope' }), { status: status[host] });
    }
    if (url.pathname.endsWith('/paths')) {
      return Response.json({
        paths: [
          { id: 1, path: `${host}/page/table`, title: 'Table', event: false },
          { id: 2, path: `${host}/vendor-model`, title: 'Vendor Model', event: true }
        ],
        more: false
      });
    }
    const start = url.searchParams.get('start').slice(0, 10);
    return Response.json({
      hits: [
        { path_id: 1, path: `${host}/page/table`, event: false, title: 'Table', stats: [{ day: start, daily: 5 }] },
        { path_id: 2, path: `${host}/vendor-model`, event: true, title: 'Vendor Model', stats: [{ day: start, daily: 0 }] }
      ],
      total: 5,
      more: false
    });
  };
  return { impl, calls };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'site-stats-'));
const noSleep = async () => {};

test('collect writes per-site stats and meta, never the key', async () => {
  const dir = tmp();
  const { impl, calls } = fakeFetch();
  const get = makeClient({ key: KEY, fetchImpl: impl, log: () => {}, sleepImpl: noSleep });
  await collect({ key: KEY, get, now: new Date('2026-12-02T10:30:00Z'), backfillDays: 10, log: () => {}, dataDir: dir });
  const ap = JSON.parse(fs.readFileSync(path.join(dir, 'stats', 'ap.json'), 'utf8'));
  assert.equal(ap.code, 'apcomparison');
  assert.equal(ap.paths['apcomparison/page/table'].e, false);
  assert.deepEqual(ap.paths['apcomparison/page/table'].d, { '2026-11-22': 5 });
  assert.equal(ap.paths['apcomparison/vendor-model'], undefined, 'paths with no views are not stored');
  assert.ok(fs.existsSync(path.join(dir, 'meta.json')));
  for (const f of ['stats/ap.json', 'stats/antenna.json', 'stats/switch.json', 'meta.json']) {
    assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(KEY), `${f} must not contain the key`);
  }
  assert.ok(calls.every(c => !c.url.includes(KEY)), 'key never in a URL');
  assert.ok(calls.every(c => c.auth === `Bearer ${KEY}`));
  assert.ok(calls.some(c => c.url.startsWith('https://switchcomparison.goatcounter.com/api/v0/stats/hits?')));
});

test('a 401 or 403 from any site stops the run and writes nothing', async () => {
  for (const code of [401, 403]) {
    const dir = tmp();
    const { impl } = fakeFetch({ status: { switchcomparison: code } });
    const get = makeClient({ key: KEY, fetchImpl: impl, log: () => {}, sleepImpl: noSleep });
    await assert.rejects(
      collect({ key: KEY, get, now: new Date('2026-12-02T10:30:00Z'), backfillDays: 3, log: () => {}, dataDir: dir }),
      err => err instanceof AuthError && err.message.includes(`switchcomparison.goatcounter.com returned ${code}`)
    );
    assert.deepEqual(fs.readdirSync(dir), [], 'nothing written');
  }
});

test('missing key is an AuthError before any request', async () => {
  await assert.rejects(collect({ key: '', get: () => assert.fail('no request'), log: () => {} }), AuthError);
});

test('429 waits for X-Rate-Limit-Reset and retries', async () => {
  let n = 0;
  const waits = [];
  const impl = async () => (++n === 1
    ? new Response('{"error":"slow down"}', { status: 429, headers: { 'X-Rate-Limit-Reset': '3' } })
    : Response.json({ ok: true }));
  const get = makeClient({ key: KEY, fetchImpl: impl, log: () => {}, sleepImpl: async ms => { waits.push(ms); } });
  assert.deepEqual(await get({ code: 'apcomparison' }, 'paths'), { ok: true });
  assert.ok(waits.includes(4000), 'waited reset + 1s');
});

test('merge replaces the refetched days and keeps older ones', () => {
  const stored = {
    first_day: '2026-11-01',
    paths: {
      'ap/x': { e: true, t: 'X', d: { '2026-11-01': 2, '2026-11-30': 9 } },
      'ap/gone': { e: true, t: 'Gone', d: { '2026-11-30': 1 } }
    }
  };
  const fresh = { 'ap/x': { e: true, t: 'X', d: { '2026-11-30': 3, '2026-12-01': 4 } } };
  const out = merge(stored, fresh, '2026-11-25', '2026-12-02');
  assert.deepEqual(out.paths['ap/x'].d, { '2026-11-01': 2, '2026-11-30': 3, '2026-12-01': 4 });
  assert.equal(out.paths['ap/gone'], undefined, 'a path whose only days were refetched as zero drops out');
  assert.equal(out.first_day, '2026-11-01');
  assert.equal(out.last_day, '2026-12-02');
});

test('page views come back from GoatCounter as "/ap/page/..." and are stored without the slash', async () => {
  const { normalizePath } = await import('../scripts/lib.mjs');
  assert.equal(normalizePath('/ap/page/table'), 'ap/page/table');
  assert.equal(normalizePath('/switch/page/closet-sizer'), 'switch/page/closet-sizer');
  assert.equal(normalizePath('ap/cisco-cw9171i'), 'ap/cisco-cw9171i', 'events are already clean');
  assert.equal(normalizePath('/'), '/', 'legacy root stays legacy');
  assert.equal(normalizePath('/index.html'), '/index.html');
  assert.equal(normalizePath('/?trk=x'), '/?trk=x');
  // A file saved before the fix keeps its older days under the clean key.
  const out = merge(
    { paths: { '/ap/page/table': { e: false, t: 'T', d: { '2026-11-01': 4, '2026-12-02': 9 } } } },
    { 'ap/page/table': { e: false, t: 'T', d: { '2026-12-02': 10 } } },
    '2026-11-28', '2026-12-03');
  assert.deepEqual(Object.keys(out.paths), ['ap/page/table']);
  assert.deepEqual(out.paths['ap/page/table'].d, { '2026-11-01': 4, '2026-12-02': 10 });
});

test('first /paths request sends no after parameter', async () => {
  const dir = tmp();
  const { impl, calls } = fakeFetch();
  const get = makeClient({ key: KEY, fetchImpl: impl, log: () => {}, sleepImpl: noSleep });
  await collect({ key: KEY, get, now: new Date('2026-12-02T10:30:00Z'), backfillDays: 3, log: () => {}, dataDir: dir });
  const first = new URL(calls.find(c => c.url.includes('/api/v0/paths')).url);
  assert.equal(first.searchParams.has('after'), false);
});

test('a passing 404 from /paths is retried', async () => {
  const dir = tmp();
  const { impl } = fakeFetch();
  let failures = 2;
  const flaky = async (url, opts) => (url.pathname.endsWith('/paths') && failures-- > 0
    ? new Response('{"error":"not found"}', { status: 404 })
    : impl(url, opts));
  const waits = [];
  const get = makeClient({ key: KEY, fetchImpl: flaky, log: () => {}, sleepImpl: async ms => { waits.push(ms); } });
  await collect({ key: KEY, get, now: new Date('2026-12-02T10:30:00Z'), backfillDays: 3, log: () => {}, dataDir: dir });
  assert.ok(waits.includes(15000) && waits.includes(30000), 'backed off before retrying');
  assert.ok(fs.existsSync(path.join(dir, 'meta.json')));
});

test('if /paths keeps returning 404, paths are found through stats/hits', async () => {
  const dir = tmp();
  const { impl, calls } = fakeFetch();
  const broken = async (url, opts) => (url.pathname.endsWith('/paths')
    ? new Response('{"error":"not found"}', { status: 404 })
    : impl(url, opts));
  const get = makeClient({ key: KEY, fetchImpl: broken, log: () => {}, sleepImpl: noSleep });
  await collect({ key: KEY, get, now: new Date('2026-12-02T10:30:00Z'), backfillDays: 10, log: () => {}, dataDir: dir });
  const ap = JSON.parse(fs.readFileSync(path.join(dir, 'stats', 'ap.json'), 'utf8'));
  assert.deepEqual(ap.paths['apcomparison/page/table'].d, { '2026-11-22': 5 });
  const listing = calls.filter(c => c.url.includes('/stats/hits') && !c.url.includes('include_paths'));
  assert.ok(listing.length >= 3, 'one listing call per site');
});
