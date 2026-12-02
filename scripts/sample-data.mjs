// Synthetic stats for trying the dashboard before real data exists.
// Writes sample/ (git-ignored) shaped exactly like data/; open the dashboard
// with ?data=sample. Uses data/catalog.json for realistic paths, leaves many
// devices at zero, and adds legacy and misspelled paths so every panel has
// something to show.
import path from 'node:path';
import { ROOT, SITES, readJson, writeJson } from './lib.mjs';

const out = path.join(ROOT, 'sample');
const catalog = readJson(path.join(ROOT, 'data', 'catalog.json'));
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const DAYS = 120;
const end = new Date('2026-12-02T00:00:00Z');
const days = Array.from({ length: DAYS }, (_, i) => new Date(end.getTime() - (DAYS - 1 - i) * 86400000).toISOString().slice(0, 10));

const scale = { ap: 1, antenna: 0.6, switch: 0.35 };
const meta = { updated: end.toISOString(), sites: {} };
for (const site of SITES) {
  const paths = {};
  const add = (p, e, t, weight, startAt = 0) => {
    const d = {};
    days.forEach((day, i) => {
      if (i < startAt) return;
      const weekday = new Date(day).getUTCDay();
      const n = Math.floor(rand() * weight * (weekday === 0 || weekday === 6 ? 0.5 : 1.2));
      if (n > 0) d[day] = n;
    });
    if (Object.keys(d).length) paths[p] = { e, t, d };
  };
  const s = scale[site.key];
  // Before the clean-path change GoatCounter saw raw URLs; the switch site only ever saw "/".
  add(site.key === 'switch' ? '/' : '/index.html', false, 'Legacy', 30 * s);
  for (const page of catalog.pages.filter(p => p.site === site.key)) {
    add(page.path, false, page.name, (page.name === 'table' || page.name === 'browse' ? 40 : 8) * s, 60);
  }
  const devices = catalog.devices.filter(d => d.site === site.key);
  devices.forEach((dev, i) => {
    if (rand() < 0.45) return; // never viewed
    const popularity = (i % 17 === 0 ? 6 : 0.4) * s;
    add(dev.path, true, `${dev.vendor} ${dev.model}`, popularity, 60);
    for (const sec of dev.sections) if (rand() < 0.6) add(sec.path, true, sec.name, popularity * 0.4, 60);
  });
  add(`${site.key}/cisco-renamed-model`, true, 'Renamed model', 2, 90);
  if (site.key === 'ap') add('ap/cisco-cw9171i/in-box', true, 'Typo section', 1, 100);
  const file = { site: site.key, code: site.code, first_day: days[0], last_day: days.at(-1), paths, updated: meta.updated };
  writeJson(path.join(out, 'stats', `${site.key}.json`), file);
  meta.sites[site.key] = { code: site.code, name: site.name, first_day: days[0], last_day: days.at(-1), paths: Object.keys(paths).length };
}
writeJson(path.join(out, 'meta.json'), meta);
writeJson(path.join(out, 'catalog.json'), catalog);
console.log(`sample data written to ${out}`);
