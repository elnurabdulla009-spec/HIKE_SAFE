import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToBase64, lat2tile, lon2tile, parseMapResource, tileInAreas, type TileArea } from './tileCodec.ts';

test('base64 matches node for every padding case and large tiles', () => {
  for (const len of [0, 1, 2, 3, 4, 5, 100, 70_001]) {
    const b = new Uint8Array(len).map((_, i) => (i * 37 + 11) & 255);
    assert.equal(bytesToBase64(b), Buffer.from(b).toString('base64'));
  }
});

test('tile numbers of Almaty at z14', () => {
  assert.equal(lon2tile(76.92, 14), 11692);
  assert.equal(lat2tile(43.24, 14), 6005);
});

test('a tile is local only inside an area and at its zooms', () => {
  const areas: TileArea[] = [{ bbox: [76.7, 42.98, 77.32, 43.4], zooms: [12, 14] }];
  assert.equal(tileInAreas(areas, 14, 11692, 6005), true); // Almaty centre
  assert.equal(tileInAreas(areas, 15, 23384, 12010), false); // zoom not stored
  assert.equal(tileInAreas(areas, 14, 0, 0), false); // far away
});

test('only well-formed map requests are accepted', () => {
  assert.deepEqual(parseMapResource({ kind: 'omt', z: 3, x: 5, y: 2 }), { kind: 'omt', z: 3, x: 5, y: 2 });
  assert.equal(parseMapResource({ kind: 'omt', z: 3, x: 8, y: 2 }), null); // x out of range at z3
  assert.equal(parseMapResource({ kind: 'dem', z: 1.5, x: 0, y: 0 }), null);
  assert.equal(parseMapResource({ kind: 'sql', z: 1, x: 0, y: 0 }), null);
  assert.deepEqual(parseMapResource({ kind: 'glyph', fontstack: 'Noto Sans Regular', range: '0-255' }),
    { kind: 'glyph', fontstack: 'Noto Sans Regular', range: '0-255' });
  assert.equal(parseMapResource({ kind: 'glyph', fontstack: "x'; drop", range: '0-255' }), null);
});
