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
