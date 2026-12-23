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

// map fill mode (default): centre-crop to slot aspect, fills 1088x480
g = m.geometry('crop', 'map');
assert.strictEqual(g.length, 1);
assert.strictEqual(g[0].dw, 1088); assert.strictEqual(g[0].dh, 480);
assert.strictEqual(g[0].dx, 0); assert.strictEqual(g[0].dy, 0);
assert.strictEqual(g[0].sw, 1632); assert.strictEqual(g[0].sh, 720);
assert.strictEqual(g[0].sx, 144); // (1920-1632)/2, sides -15%
assert.deepStrictEqual(m.layerVideoSize(g[0], 0, 'map', 'crop'), [1088, 480]);
assert.ok(Math.abs(m.mapLadderBytes(0, 'crop') / 1048576 - 4.49) < 0.05, 'fill top ' + m.mapLadderBytes(0, 'crop'));
assert.ok(m.mapLadderBytes(0, 'crop') < 5.0 * 1048576, 'fill under ceiling with headroom');
for (var q = 1; q < m.MAP_FILL_LADDER.length; q++) assert.ok(m.mapLadderBytes(q, 'crop') < m.mapLadderBytes(q - 1, 'crop'));
// box sampling: half black / half white capture -> smooth mid-grey at boundary, no nearest aliasing step
var data2 = Buffer.alloc(W * H * 4);
for (var yy = 0; yy < H; yy++) for (var xx = 0; xx < W; xx++) { var v = xx < W / 2 ? 0 : 255, ii = (yy * W + xx) * 4; data2[ii] = data2[ii + 1] = data2[ii + 2] = v; data2[ii + 3] = 255; }
var img2 = { width: W, height: H, bgr: true, data: data2 };
var fgeo = m.geometry('crop', 'map')[0];
var fatlas = m.toYUVAtlas(img2, fgeo, 1088, 480, null);
var midRow = 240 * 1088;
assert.ok(fatlas[midRow + 100] < 10, 'left black Y=' + fatlas[midRow + 100]);
assert.ok(fatlas[midRow + 988] > 245, 'right white Y=' + fatlas[midRow + 988]);
var boundary = [];
for (var bx = 540; bx <= 548; bx++) boundary.push(fatlas[midRow + bx]);
assert.ok(boundary.some(function (v) { return v > 40 && v < 215; }), 'box-averaged boundary has mid values: ' + boundary.join(','));
// sharpen: step edge contrast increases, flat area unchanged
var sy = Buffer.alloc(16 * 16, 100);
for (var r2 = 0; r2 < 16; r2++) for (var c2 = 8; c2 < 16; c2++) sy[r2 * 16 + c2] = 160;
m.sharpenY(sy, 16, 16, 0.35);
assert.ok(sy[8 * 16 + 7] < 100 && sy[8 * 16 + 8] > 160, 'unsharp overshoot ' + sy[8 * 16 + 7] + '/' + sy[8 * 16 + 8]);
assert.strictEqual(sy[8 * 16 + 2], 100, 'flat area unchanged');
// perf: fill-mode conversion incl. box+sharpen
var t1 = Date.now(), N2 = 20;
for (var k2 = 0; k2 < N2; k2++) fatlas = m.toYUVAtlas(img2, fgeo, 1088, 480, fatlas);
console.log('fill convert 1088x480 box+sharpen: ' + ((Date.now() - t1) / N2).toFixed(1) + ' ms/frame (host CPU)');
console.log('clarity tests passed');
