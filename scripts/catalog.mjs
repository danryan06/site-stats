// Build the list of every path the three sites can send (pages, devices,
// sections) from the sites' own data files, with the same slug rules as
// usage.js. GoatCounter only knows paths that were viewed; this list is what
// lets the dashboard show the ones that never were.
//
// Usage: node scripts/catalog.mjs <sources-dir>
//   <sources-dir> holds checkouts (full or sparse) of
//   ap-comparison/, antenna-comparison/ and switch-comparison/.
// Writes data/catalog.json.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, readJson, slug, writeJson } from './lib.mjs';

// Fixed page and section lists; keep in step with each site's tracking.md.
export const PAGES = {
  ap: ['table', 'detail', 'finder', 'compare', 'submit', 'edit', 'changes', 'data-issues'],
  antenna: ['table', 'detail', 'finder', 'compare', 'submit', 'edit', 'changes', 'not-found'],
  switch: ['browse', 'compare', 'closet-sizer', 'accessories', 'about', 'check']
};

export const SECTIONS = {
  ap: { 'in-the-box': 'In the Box', mounts: 'Orderable Mounts' },
  antenna: { patterns: 'Radiation patterns', drawing: 'Mechanical drawing', photos: 'Photos' },
  switch: { transceivers: 'Transceiver/Optics' }
};

function device(site, vendor, model, sections) {
  const base = `${site}/${slug(vendor, model)}`;
  return {
    path: base,
    site,
    vendor: String(vendor || ''),
    model: String(model || ''),
    sections: sections.map(name => ({ name, path: `${base}/${name}` }))
  };
}

// ap.html: In the Box when the entry has an in_box key; Orderable Mounts when
// mounts.json lists the AP's slug in compatible_aps.
export function apDevices(apData, mounts) {
  const mounted = new Set((Array.isArray(mounts) ? mounts : []).flatMap(m => m.compatible_aps || []));
  return apData.map(e => {
    const sections = [];
    if (Object.prototype.hasOwnProperty.call(e, 'in_box')) sections.push('in-the-box');
    if (mounted.has(slug(e.vendor, e.model))) sections.push('mounts');
    return device('ap', e.vendor, e.model, sections);
  });
}

// js/antenna.js: the gallery each section's images appear in.
export function antennaDevices(catalog) {
  const kind = e => {
    const k = e.dimension_image_kind;
    if (k === 'mechanical' || k === 'mechanical_drawing') return 'mechanical';
    if (k === 'assembly' || k === 'assembly_render') return 'assembly';
    return null;
  };
  return catalog.map(e => {
    const sections = [];
    if (Array.isArray(e.pattern_images) && e.pattern_images.length) sections.push('patterns');
    if (e.dimension_image_url && kind(e) === 'mechanical') sections.push('drawing');
    if (e.image_url || (Array.isArray(e.images) && e.images.length) || (e.dimension_image_url && kind(e) === 'assembly')) {
      sections.push('photos');
    }
    return device('antenna', e.vendor, e.sku || e.model, sections);
  });
}

// src/index.html: the Transceiver/Optics button shows when accForSwitch() finds
// a catalog (by the family's vendor folder, then by display vendor).
export function switchDevices(families, accessories) {
  const byId = new Map(accessories.map(a => [a.id, a]));
  const byVendor = new Map(accessories.map(a => [a.vendor, a]));
  return families.flatMap(f => {
    const hasOptics = (f.vendorSlug && byId.has(f.vendorSlug)) || byVendor.has(f.vendor);
    return (f.models || []).map(m => device('switch', f.vendor, m.sku, hasOptics ? ['transceivers'] : []));
  });
}

function loadSwitch(dir) {
  const index = readJson(path.join(dir, 'data', 'index.json'));
  const families = index.families.map(p => ({ ...readJson(path.join(dir, 'data', p)), vendorSlug: p.split('/')[1] || '' }));
  const accessories = (index.accessories || []).map(p => ({
    ...readJson(path.join(dir, 'data', p)),
    id: p.replace(/^accessories\//, '').replace(/\.json$/, '')
  }));
  return { families, accessories };
}

function commitOf(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function buildCatalog(sourcesDir) {
  const ap = path.join(sourcesDir, 'ap-comparison');
  const antenna = path.join(sourcesDir, 'antenna-comparison');
  const sw = path.join(sourcesDir, 'switch-comparison');
  const { families, accessories } = loadSwitch(sw);
  const devices = [
    ...apDevices(readJson(path.join(ap, 'ap_data.json')), readJson(path.join(ap, 'mounts.json'))),
    ...antennaDevices(readJson(path.join(antenna, 'antenna_catalog.json'))),
    ...switchDevices(families, accessories)
  ];
  const seen = new Set();
  for (const d of devices) {
    if (seen.has(d.path)) throw new Error(`duplicate device path ${d.path}: two catalog entries slug the same way`);
    seen.add(d.path);
  }
  const pages = Object.entries(PAGES).flatMap(([site, names]) =>
    names.map(name => ({ site, name, path: `${site}/page/${name}` })));
  return {
    sources: {
      'ap-comparison': commitOf(ap),
      'antenna-comparison': commitOf(antenna),
      'switch-comparison': commitOf(sw)
    },
    section_labels: SECTIONS,
    pages,
    devices
  };
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) {
    console.error('usage: node scripts/catalog.mjs <sources-dir>');
    process.exit(2);
  }
  const catalog = buildCatalog(dir);
  writeJson(path.join(DATA_DIR, 'catalog.json'), catalog);
  const sections = catalog.devices.reduce((n, d) => n + d.sections.length, 0);
  console.log(`catalog: ${catalog.pages.length} pages, ${catalog.devices.length} devices, ${sections} sections`);
}
