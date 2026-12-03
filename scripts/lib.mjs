// Shared config and helpers for the collector, the catalog builder and the tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');

// One GoatCounter site per comparison site. `key` is the <site> prefix in every path.
export const SITES = [
  { key: 'ap', code: 'apcomparison', name: 'AP Comparison', repo: 'danryan06/ap-comparison' },
  { key: 'antenna', code: 'antennacomparison', name: 'Antenna Comparison', repo: 'danryan06/antenna-comparison' },
  { key: 'switch', code: 'switchcomparison', name: 'Switch Comparison', repo: 'danryan06/switch-comparison' }
];

// Must match slug() in usage.js on the three sites exactly (see their tracking.md).
export function slug(...parts) {
  return parts
    .map(part => (part == null ? '' : String(part)))
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

// GoatCounter stores page views with a leading "/" (hit.go cleanPath: "/" + path)
// and strips it from events, so "ap/page/table" comes back as "/ap/page/table".
// Map our clean page paths back; raw legacy URLs ("/", "/index.html") are untouched.
const CLEAN_PAGE = new RegExp(`^/(${SITES.map(s => s.key).join('|')})/`);
export function normalizePath(path) {
  return CLEAN_PAGE.test(path) ? path.slice(1) : path;
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Stable output: sorted object keys, so daily commits only show real changes.
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(sortKeys(value), null, 1) + '\n');
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]));
  }
  return value;
}
