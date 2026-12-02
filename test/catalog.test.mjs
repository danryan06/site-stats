import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slug } from '../scripts/lib.mjs';
import { antennaDevices, apDevices, switchDevices } from '../scripts/catalog.mjs';

test('slug matches the sites (usage.js / apSlug / slugifyAntenna)', () => {
  assert.equal(slug('Cisco', 'CW9171I'), 'cisco-cw9171i');
  assert.equal(slug('Cisco Meraki', 'CW9166I'), 'cisco-meraki-cw9166i');
  assert.equal(slug('AccelTex / Hubbell', 'ATS-03414'), 'acceltex-hubbell-ats-03414');
  assert.equal(slug('HPE Aruba', 'JL658A'), 'hpe-aruba-jl658a');
  assert.equal(slug('Cisco', 'C-ANT9101'), 'cisco-c-ant9101');
  assert.equal(slug(' Ubiquiti ', 'U7 Pro (XG)'), 'ubiquiti-u7-pro-xg');
  assert.equal(slug('Vendor', 'Model–X'), 'vendor-model-x', 'unicode dash');
  assert.equal(slug('Vendor', undefined), 'vendor');
});

test('AP sections follow in_box and mounts.json', () => {
  const [a, b] = apDevices(
    [{ vendor: 'Cisco', model: 'CW9171I', in_box: [] }, { vendor: 'Aruba', model: 'AP-655' }],
    [{ compatible_aps: ['aruba-ap-655'] }]
  );
  assert.equal(a.path, 'ap/cisco-cw9171i');
  assert.deepEqual(a.sections.map(s => s.path), ['ap/cisco-cw9171i/in-the-box']);
  assert.deepEqual(b.sections.map(s => s.name), ['mounts']);
});

test('antenna sections follow the detail page galleries', () => {
  const [a, b] = antennaDevices([
    { vendor: 'Ventev', sku: 'M6060', pattern_images: [{}], dimension_image_url: 'x.png', dimension_image_kind: 'mechanical_drawing', image_url: 'y.png' },
    { vendor: 'PCTEL', sku: 'P1', dimension_image_url: 'z.png', dimension_image_kind: 'assembly' }
  ]);
  assert.deepEqual(a.sections.map(s => s.name), ['patterns', 'drawing', 'photos']);
  assert.deepEqual(b.sections.map(s => s.name), ['photos'], 'assembly render shows under photos');
});

test('switch transceivers section needs an accessory catalog', () => {
  const devices = switchDevices(
    [
      { vendor: 'Cisco', vendorSlug: 'cisco-nexus', models: [{ sku: 'N9K-1' }] },
      { vendor: 'Meter', vendorSlug: 'meter', models: [{ sku: 'MS12' }] }
    ],
    [{ id: 'cisco-nexus', vendor: 'Cisco' }]
  );
  assert.deepEqual(devices.map(d => [d.path, d.sections.length]), [['switch/cisco-n9k-1', 1], ['switch/meter-ms12', 0]]);
});
