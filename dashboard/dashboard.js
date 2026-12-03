// Site Stats dashboard. Reads only the JSON the daily workflow saves in data/
// (or sample/ with ?data=sample). Everything is built with DOM calls and
// textContent: paths and titles come from a public GoatCounter endpoint and
// must never be parsed as HTML.
'use strict';

const SITES = [
  { key: 'ap', name: 'AP Comparison', color: '#6C9BF2' },
  { key: 'antenna', name: 'Antenna Comparison', color: '#E76624' },
  { key: 'switch', name: 'Switch Comparison', color: '#35B3A4' }
];
const SITE = Object.fromEntries(SITES.map(s => [s.key, s]));
const DATA = new URLSearchParams(location.search).get('data') === 'sample' ? '../sample/' : '../data/';
const DAY_MS = 86400000;
const fmt = n => Number(n || 0).toLocaleString('en-US');
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(a && a / b < 0.1 ? 1 : 0)}%` : '–');

const state = { range: '30', meta: null, catalog: null, stats: {}, index: null, showAllRare: false, showAllUnmatched: false };
try { state.range = localStorage.getItem('stats-range') || '30'; } catch (_) { /* private mode */ }

// GoatCounter prefixes page-view paths with "/"; same rule as scripts/lib.mjs normalizePath().
const CLEAN_PAGE = /^\/(ap|antenna|switch)\//;
const normalizePath = p => (CLEAN_PAGE.test(p) ? p.slice(1) : p);

// ---------- DOM helpers ----------
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const SVG = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : String(c));
  return el;
}
const $ = id => document.getElementById(id);
const swatch = key => h('span', { class: 'swatch', style: { background: SITE[key].color }, 'aria-hidden': 'true' });

// ---------- tooltip ----------
const tip = $('tip');
function showTip(x, y, rows) {
  tip.replaceChildren(...rows);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(x + 14, innerWidth - r.width - 8)}px`;
  tip.style.top = `${Math.max(8, y - r.height - 10)}px`;
}
const hideTip = () => { tip.hidden = true; };
function tipFor(el, rows) {
  el.addEventListener('mousemove', e => showTip(e.clientX, e.clientY, rows()));
  el.addEventListener('mouseleave', hideTip);
}

// ---------- data ----------
async function getJson(name) {
  const res = await fetch(DATA + name, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

function buildIndex(catalog) {
  const devices = new Map();
  const sections = new Map();
  const pages = new Map();
  for (const d of catalog.devices) {
    devices.set(d.path, d);
    for (const sec of d.sections) sections.set(sec.path, { device: d, name: sec.name });
  }
  for (const p of catalog.pages) pages.set(p.path, p);
  return { devices, sections, pages };
}

function rangeDays() {
  const sites = Object.values(state.meta.sites);
  const last = sites.map(x => x.last_day).sort().at(-1);
  let first;
  if (state.range === 'all') first = sites.map(x => x.first_day).sort()[0];
  else first = new Date(Date.parse(last) - (Number(state.range) - 1) * DAY_MS).toISOString().slice(0, 10);
  const days = [];
  for (let t = Date.parse(first); t <= Date.parse(last); t += DAY_MS) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

// Everything the panels need for one site, over the selected days.
function summarise(siteKey, days) {
  const first = days[0];
  const last = days.at(-1);
  const stats = state.stats[siteKey];
  const { devices, sections, pages } = state.index;
  const out = {
    daily: Object.fromEntries(days.map(d => [d, 0])),
    pageViews: 0, deviceViews: new Map(), sectionOpens: new Map(), pageCounts: new Map(), unmatched: []
  };
  for (const [rawPath, entry] of Object.entries(stats.paths || {})) {
    const path = normalizePath(rawPath);
    let total = 0;
    for (const [day, n] of Object.entries(entry.d)) {
      if (day < first || day > last) continue;
      total += n;
      if (!entry.e) out.daily[day] += n;
    }
    if (!total) continue;
    if (!entry.e) out.pageViews += total;
    const add = (map, n) => map.set(path, (map.get(path) || 0) + n);
    if (pages.has(path)) add(out.pageCounts, total);
    else if (entry.e && devices.has(path) && devices.get(path).site === siteKey) add(out.deviceViews, total);
    else if (entry.e && sections.has(path) && sections.get(path).device.site === siteKey) add(out.sectionOpens, total);
    else out.unmatched.push({ path, event: !!entry.e, title: entry.t || '', views: total, kind: classify(siteKey, path, entry) });
  }
  return out;
}

function classify(siteKey, path, entry) {
  const { devices } = state.index;
  if (path.startsWith('/')) return 'legacy URL';
  if (!path.startsWith(`${siteKey}/`)) return 'wrong site prefix';
  if (path.startsWith(`${siteKey}/page/`)) return entry.e ? 'page path sent as event' : 'unknown page';
  if (!entry.e) return 'device path sent as page view';
  const parts = path.split('/');
  if (parts.length === 3 && devices.has(`${parts[0]}/${parts[1]}`)) return 'unknown section';
  if (parts.length === 3) return 'unknown device + section';
  return 'unknown device';
}

// ---------- panels ----------
function renderKpis(sum) {
  $('kpis').replaceChildren(...SITES.map(site => {
    const x = sum[site.key];
    const catalogDevices = state.catalog.devices.filter(d => d.site === site.key).length;
    const opens = [...x.deviceViews.values()].reduce((a, b) => a + b, 0);
    const secOpens = [...x.sectionOpens.values()].reduce((a, b) => a + b, 0);
    return h('div', { class: 'kpi' },
      h('h3', {}, swatch(site.key), site.name),
      h('dl', {},
        h('dt', { text: 'Page views' }), h('dt', { text: 'Device opens' }),
        h('dd', { text: fmt(x.pageViews) }), h('dd', { text: fmt(opens) }),
        h('dt', { text: 'Section opens' }), h('dt', { text: 'Devices viewed' }),
        h('dd', { text: fmt(secOpens) }),
        h('dd', {}, fmt(x.deviceViews.size), ' ', h('small', { text: `of ${fmt(catalogDevices)} (${pct(x.deviceViews.size, catalogDevices)})` }))));
  }));
}

function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v);
}

function renderLine(sum, days) {
  const box = $('lineChart');
  const W = Math.max(320, box.clientWidth);
  const H = 260;
  const m = { l: 44, r: 92, t: 10, b: 26 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const max = niceMax(Math.max(1, ...SITES.flatMap(site => days.map(d => sum[site.key].daily[d]))));
  const x = i => m.l + (days.length === 1 ? iw / 2 : (i * iw) / (days.length - 1));
  const y = v => m.t + ih - (v / max) * ih;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Daily page views per site; use "Show as table" for the numbers' });
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    svg.append(s('line', { class: 'gridline', x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v) }),
      s('text', { class: 'axis', x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, fmt(Math.round(v))));
  }
  const ticks = Math.min(days.length, Math.max(2, Math.floor(iw / 90)));
  for (let k = 0; k < ticks; k++) {
    const i = Math.round((k * (days.length - 1)) / Math.max(1, ticks - 1));
    const label = new Date(days[i] + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    svg.append(s('text', { class: 'axis', x: x(i), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle' }, label));
  }
  // End labels, nudged apart so they never overlap.
  const ends = SITES.map(site => ({ site, v: sum[site.key].daily[days.at(-1)], y: y(sum[site.key].daily[days.at(-1)]) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 14);
  for (const site of SITES) {
    const pts = days.map((d, i) => `${x(i).toFixed(1)},${y(sum[site.key].daily[d]).toFixed(1)}`).join(' ');
    svg.append(s('polyline', { class: 'series', points: pts, stroke: site.color }));
  }
  for (const e of ends) svg.append(s('text', { class: 'endlabel', x: m.l + iw + 8, y: e.y + 4 }, e.site.name.replace(' Comparison', '')));
  const cross = s('line', { class: 'cross', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
  const dots = SITES.map(site => s('circle', { class: 'dot', r: 4.5, fill: site.color, visibility: 'hidden' }));
  const hit = s('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' });
  svg.append(cross, ...dots, hit);
  const move = e => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - m.l) / iw) * (days.length - 1))));
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    SITES.forEach((site, k) => {
      dots[k].setAttribute('cx', x(i)); dots[k].setAttribute('cy', y(sum[site.key].daily[days[i]])); dots[k].setAttribute('visibility', 'visible');
    });
    showTip(e.clientX, e.clientY, [
      h('div', { text: new Date(days[i] + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) }),
      ...SITES.map(site => h('div', { class: 'row' }, h('span', {}, swatch(site.key), ' ', site.name), h('b', { text: fmt(sum[site.key].daily[days[i]]) })))
    ]);
  };
  hit.addEventListener('mousemove', move);
  hit.addEventListener('mouseleave', () => { hideTip(); cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); });
  box.replaceChildren(svg);

  $('lineLegend').replaceChildren(...SITES.map(site => h('span', {}, swatch(site.key), site.name)));
  $('lineTable').replaceChildren(h('table', {},
    h('thead', {}, h('tr', {}, h('th', { text: 'Day' }), ...SITES.map(site => h('th', { class: 'n', text: site.name })))),
    h('tbody', {}, ...days.slice().reverse().map(d => h('tr', {}, h('td', { text: d }), ...SITES.map(site => h('td', { class: 'n', text: fmt(sum[site.key].daily[d]) })))))));
}

function barList(rows, color, max) {
  if (!rows.length) return h('p', { class: 'empty', text: 'Nothing in this range.' });
  return h('ul', { class: 'bars' }, ...rows.map(r => {
    const li = h('li', {},
      h('span', { class: 'name', text: r.name }),
      h('span', { class: 'num' }, fmt(r.value), r.extra ? h('small', { text: ` ${r.extra}` }) : null),
      h('span', { class: 'track' }, h('span', { class: 'fill', style: { width: `${max ? (100 * r.value) / max : 0}%`, background: color, display: 'block' } })));
    tipFor(li, () => [h('div', { text: r.name }), ...(r.tip || []).map(t => h('div', { class: 'row' }, h('span', { text: t[0] }), h('b', { text: t[1] })))]);
    return li;
  }));
}

function renderTop(sum) {
  $('topDevices').replaceChildren(...SITES.map(site => {
    const x = sum[site.key];
    const top = [...x.deviceViews.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const allOpens = [...x.deviceViews.values()].reduce((a, b) => a + b, 0);
    const rows = top.map(([path, n]) => {
      const d = state.index.devices.get(path);
      const secs = d.sections.reduce((acc, sec) => acc + (x.sectionOpens.get(sec.path) || 0), 0);
      return { name: `${d.vendor} ${d.model}`, value: n, tip: [['Opens', fmt(n)], ['Share of device opens', pct(n, allOpens)], ['Section opens', fmt(secs)], ['Path', path]] };
    });
    const byVendor = new Map();
    for (const [path, n] of x.deviceViews) {
      const v = state.index.devices.get(path).vendor;
      byVendor.set(v, (byVendor.get(v) || 0) + n);
    }
    const vendors = [...byVendor.entries()].sort((a, b) => b[1] - a[1]);
    const catalogByVendor = new Map();
    for (const d of state.catalog.devices) if (d.site === site.key) catalogByVendor.set(d.vendor, (catalogByVendor.get(d.vendor) || 0) + 1);
    const vrows = vendors.map(([v, n]) => {
      const viewed = [...x.deviceViews.keys()].filter(p => state.index.devices.get(p).vendor === v).length;
      return { name: v, value: n, extra: pct(n, allOpens), tip: [['Opens', fmt(n)], ['Share', pct(n, allOpens)], ['Models viewed', `${viewed} of ${catalogByVendor.get(v) || 0}`]] };
    });
    return h('div', { class: 'card' },
      h('h3', {}, swatch(site.key), site.name),
      barList(rows, site.color, top.length ? top[0][1] : 0),
      h('h4', { text: 'By vendor' }),
      barList(vrows, site.color, vendors.length ? vendors[0][1] : 0));
  }));
}

function renderSections(sum) {
  $('sectionUsage').replaceChildren(...SITES.map(site => {
    const x = sum[site.key];
    const labels = state.catalog.section_labels[site.key] || {};
    const allViews = [...x.deviceViews.values()].reduce((a, b) => a + b, 0);
    const rows = Object.entries(labels).map(([name, label]) => {
      let opens = 0;
      let eligibleViews = 0;
      let eligibleDevices = 0;
      for (const d of state.catalog.devices) {
        if (d.site !== site.key) continue;
        const sec = d.sections.find(z => z.name === name);
        if (!sec) continue;
        eligibleDevices++;
        opens += x.sectionOpens.get(sec.path) || 0;
        eligibleViews += x.deviceViews.get(d.path) || 0;
      }
      return {
        name: label,
        value: opens,
        extra: `· ${pct(opens, allViews)} of device views · ${pct(opens, eligibleViews)} of eligible`,
        tip: [['Opens', fmt(opens)], ['Of all device views', pct(opens, allViews)], ['Of views of devices with it', pct(opens, eligibleViews)], ['Devices with this section', fmt(eligibleDevices)]]
      };
    });
    const max = Math.max(0, ...rows.map(r => r.value));
    return h('div', { class: 'card' }, h('h3', {}, swatch(site.key), site.name), barList(rows, site.color, max));
  }));
}

function rareRows(sum) {
  const site = $('rareSite').value;
  const kind = $('rareKind').value;
  const max = Number($('rareMax').value);
  const onlyViewed = $('rareViewed').checked;
  const q = $('rareQ').value.trim().toLowerCase();
  const rows = [];
  const want = key => site === 'all' || site === key;
  if (kind === 'pages') {
    for (const p of state.catalog.pages) {
      if (!want(p.site)) continue;
      const n = sum[p.site].pageCounts.get(p.path) || 0;
      if (n <= max) rows.push({ site: p.site, vendor: '', model: p.name, section: '', path: p.path, views: n });
    }
  } else {
    for (const d of state.catalog.devices) {
      if (!want(d.site)) continue;
      const x = sum[d.site];
      const dv = x.deviceViews.get(d.path) || 0;
      if (kind === 'devices') {
        if (dv <= max) rows.push({ site: d.site, vendor: d.vendor, model: d.model, section: '', path: d.path, views: dv });
      } else {
        if (onlyViewed && !dv) continue;
        for (const sec of d.sections) {
          const n = x.sectionOpens.get(sec.path) || 0;
          if (n <= max) rows.push({ site: d.site, vendor: d.vendor, model: d.model, section: state.catalog.section_labels[d.site][sec.name] || sec.name, path: sec.path, deviceViews: dv, views: n });
        }
      }
    }
  }
  const filtered = q ? rows.filter(r => `${r.vendor} ${r.model} ${r.section} ${r.path}`.toLowerCase().includes(q)) : rows;
  filtered.sort((a, b) => a.views - b.views || (b.deviceViews || 0) - (a.deviceViews || 0) || a.site.localeCompare(b.site) || a.vendor.localeCompare(b.vendor) || a.model.localeCompare(b.model, 'en', { numeric: true }));
  return { rows: filtered, kind, max };
}

function renderRare(sum) {
  const { rows, kind, max } = rareRows(sum);
  $('rareViewedWrap').hidden = kind !== 'sections';
  const totals = SITES.map(site => {
    const universe = kind === 'pages' ? state.catalog.pages.filter(p => p.site === site.key).length
      : kind === 'devices' ? state.catalog.devices.filter(d => d.site === site.key).length
        : state.catalog.devices.filter(d => d.site === site.key).reduce((n, d) => n + d.sections.length, 0);
    const n = rows.filter(r => r.site === site.key).length;
    return h('span', {}, swatch(site.key), ' ', site.name, ': ', h('b', { text: fmt(n) }), ` of ${fmt(universe)} ${kind} with ${max === 0 ? 'no' : `≤ ${max}`} views`);
  });
  $('rareSummary').replaceChildren(...totals);
  const limit = state.showAllRare ? rows.length : 200;
  const head = ['Site', 'Vendor', kind === 'pages' ? 'Page' : 'Model', ...(kind === 'sections' ? ['Section', 'Device views'] : []), 'Views', 'Path'];
  const table = h('table', {},
    h('thead', {}, h('tr', {}, ...head.map(t => h('th', { class: t.includes('iews') ? 'n' : null, text: t })))),
    h('tbody', {}, ...rows.slice(0, limit).map(r => h('tr', {},
      h('td', {}, swatch(r.site), ' ', r.site),
      h('td', { text: r.vendor }),
      h('td', { text: r.model }),
      ...(kind === 'sections' ? [h('td', { text: r.section }), h('td', { class: 'n', text: fmt(r.deviceViews) })] : []),
      h('td', { class: 'n', text: fmt(r.views) }),
      h('td', {}, h('code', { text: r.path }))))));
  const more = rows.length > limit
    ? h('button', { type: 'button', class: 'ghost more', text: `Show all ${fmt(rows.length)}`, onclick: () => { state.showAllRare = true; renderRare(sum); } })
    : null;
  $('rareList').replaceChildren(rows.length ? table : h('p', { class: 'empty', text: 'Nothing matches.' }), more || '');
}

function renderUnmatched(sum) {
  const rows = SITES.flatMap(site => sum[site.key].unmatched.map(u => ({ ...u, site: site.key })))
    .sort((a, b) => (a.kind === 'legacy URL') - (b.kind === 'legacy URL') || b.views - a.views);
  if (!rows.length) {
    $('unmatched').replaceChildren(h('p', { class: 'empty', text: 'Every recorded path matches the catalog.' }));
    return;
  }
  const limit = state.showAllUnmatched ? rows.length : 100;
  $('unmatched').replaceChildren(h('table', {},
    h('thead', {}, h('tr', {}, ...['Site', 'Path', 'Type', 'Kind', 'Title', 'Views'].map(t => h('th', { class: t === 'Views' ? 'n' : null, text: t })))),
    h('tbody', {}, ...rows.slice(0, limit).map(r => h('tr', {},
      h('td', {}, swatch(r.site), ' ', r.site),
      h('td', {}, h('code', { text: r.path })),
      h('td', { text: r.event ? 'event' : 'page view' }),
      h('td', {}, h('span', { class: 'tag', text: r.kind })),
      h('td', { text: r.title.slice(0, 120) }),
      h('td', { class: 'n', text: fmt(r.views) }))))),
  rows.length > limit ? h('button', { type: 'button', class: 'ghost more', text: `Show all ${fmt(rows.length)}`, onclick: () => { state.showAllUnmatched = true; renderUnmatched(sum); } }) : '');
}

let current = null;
function render() {
  document.querySelectorAll('.range button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.range === state.range)));
  const days = rangeDays();
  const sum = Object.fromEntries(SITES.map(site => [site.key, summarise(site.key, days)]));
  current = { sum, days };
  renderKpis(sum);
  renderLine(sum, days);
  renderTop(sum);
  renderSections(sum);
  renderRare(sum);
  renderUnmatched(sum);
}

function status(text) {
  $('status').hidden = !text;
  $('status').textContent = text || '';
}

async function init() {
  try {
    state.meta = await getJson('meta.json');
  } catch (_) {
    $('updated').textContent = 'No data';
    status('No stats saved yet. Run the "Collect stats" workflow (Actions → Collect stats → Run workflow), git pull, and reload. To preview the layout, run "npm run sample" and open this page with ?data=sample.');
    return;
  }
  try {
    state.catalog = await getJson('catalog.json');
    for (const site of SITES) state.stats[site.key] = await getJson(`stats/${site.key}.json`);
  } catch (err) {
    status(`Could not load the saved data: ${err.message}`);
    return;
  }
  state.index = buildIndex(state.catalog);
  const when = new Date(state.meta.updated);
  $('updated').textContent = `${DATA.includes('sample') ? 'SAMPLE DATA · ' : ''}Updated ${when.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} · ${fmt(state.catalog.devices.length)} devices in catalog`;
  document.querySelectorAll('.range button').forEach(b => b.addEventListener('click', () => {
    state.range = b.dataset.range;
    try { localStorage.setItem('stats-range', state.range); } catch (_) { /* ignore */ }
    render();
  }));
  $('rareSite').append(...SITES.map(site => h('option', { value: site.key, text: site.name })));
  ['rareSite', 'rareKind', 'rareMax', 'rareViewed'].forEach(id => $(id).addEventListener('change', () => { state.showAllRare = false; renderRare(current.sum); }));
  $('rareQ').addEventListener('input', () => renderRare(current.sum));
  $('lineTableBtn').addEventListener('click', e => {
    const open = $('lineTable').hidden;
    $('lineTable').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
    e.currentTarget.textContent = open ? 'Hide table' : 'Show as table';
  });
  let t;
  addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => current && renderLine(current.sum, current.days), 150); });
  render();
}

init();
