'use strict';
var assert = require('assert');
var m = require('../native/carplay-mirror/mirror.js');

// geometry: contain never touches gear window / bottom strip
var g = m.geometry('contain');
assert.strictEqual(g.length, 1);
assert.ok(g[0].dy + g[0].dh <= m.GEAR.y0, 'contain ends above bottom strip');
assert.strictEqual(g[0].sw, 1920); assert.strictEqual(g[0].sh, 720);
// crop: three layers, none covering gear window
g = m.geometry('crop');
assert.strictEqual(g.length, 3);
g.forEach(function (r) {
    var coversGear = r.dx < m.GEAR.x1 && r.dx + r.dw > m.GEAR.x0 && r.dy + r.dh > m.GEAR.y0;
    assert.ok(!coversGear, 'layer must not cover gear window');
});
// bandwidth ladder under 4.7 MB/s at top rung
assert.ok(m.ladderBytes(0) < 4.7 * 1048576, 'top rung ' + m.ladderBytes(0));
for (var i = 1; i < m.LADDER.length; i++) assert.ok(m.ladderBytes(i) <= m.ladderBytes(i - 1) || m.LADDER[i][2] > m.LADDER[i - 1][2]);
// YUV conversion: solid red BGRA frame -> Y~76, V high, U low
var W = 1920, H = 720, data = Buffer.alloc(W * H * 4);
for (var p = 0; p < W * H; p++) { data[p * 4] = 0; data[p * 4 + 1] = 0; data[p * 4 + 2] = 255; data[p * 4 + 3] = 255; }
var img = { width: W, height: H, bgr: true, data: data };
var geo = m.geometry('contain')[0];
var vs = m.layerVideoSize(geo, 0);
var atlas = m.toYUVAtlas(img, geo, vs[0], vs[1], null);
assert.strictEqual(atlas.length, vs[0] * vs[1] * 1.5);
assert.ok(Math.abs(atlas[0] - 76) <= 2, 'Y red=' + atlas[0]);
var base = vs[0] * vs[1], half = vs[0] >> 1;
assert.ok(atlas[base + half] > 240, 'V red=' + atlas[base + half]);
assert.ok(atlas[base] < 100, 'U red=' + atlas[base]);

// perf smoke: one full-frame conversion at top rung
var t0 = Date.now(), N = 20;
for (var k = 0; k < N; k++) atlas = m.toYUVAtlas(img, geo, vs[0], vs[1], atlas);
console.log('convert ' + vs[0] + 'x' + vs[1] + ': ' + ((Date.now() - t0) / N).toFixed(1) + ' ms/frame (host CPU, car will be slower)');
console.log('all tests passed');

// map target (default): whole screen contain-fit into 1088x480 slot
g = m.geometry('contain', 'map');
assert.strictEqual(g.length, 1);
assert.strictEqual(g[0].dw, 1088); assert.strictEqual(g[0].dh, 408);
assert.strictEqual(g[0].dx, 0); assert.strictEqual(g[0].dy, 36);
assert.strictEqual(g[0].sw, 1920); assert.strictEqual(g[0].sh, 720);
assert.ok(g[0].dy + g[0].dh <= m.MAP_H, 'inside map slot');
// map bandwidth top rung ~3.18 MB/s, ladder descending
assert.ok(Math.abs(m.mapLadderBytes(0) / 1048576 - 3.18) < 0.05, 'map top ' + m.mapLadderBytes(0));
for (var j = 1; j < m.MAP_LADDER.length; j++) assert.ok(m.mapLadderBytes(j) < m.mapLadderBytes(j - 1));
var mvs = m.layerVideoSize(g[0], 0, 'map');
assert.deepStrictEqual(mvs, [1088, 408]);
// status file format (theme waze.js: state/target/hosted===1)
assert.deepStrictEqual(m.statusObject(true, 'map', true), { state: 'showing', target: 'map', hosted: 1 });
assert.deepStrictEqual(m.statusObject(true, 'map', false), { state: 'showing', target: 'map' });
assert.deepStrictEqual(m.statusObject(false, 'map', false), { state: 'idle', target: 'map' });
console.log('map-target tests passed');
