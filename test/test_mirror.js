'use strict';
var assert = require('assert');
var m = require('../native/carplay-mirror/mirror.js');

// geometry: contain never touches gear window / bottom strip
var g = m.geometry('contain', 'panel', { crop: false, width: 140 });
assert.strictEqual(g.length, 1);
assert.ok(g[0].dy + g[0].dh <= m.GEAR.y0, 'contain ends above bottom strip');
assert.strictEqual(g[0].sw, 1920); assert.strictEqual(g[0].sh, 720);
// crop: three layers, none covering gear window
g = m.geometry('crop', 'panel', { crop: false, width: 140 });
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
var geo = m.geometry('contain', 'panel', { crop: false, width: 140 })[0];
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
g = m.geometry('contain', 'map', { crop: false, width: 140 });
assert.strictEqual(g.length, 1);
assert.strictEqual(g[0].dw, 1088); assert.strictEqual(g[0].dh, 408);
assert.strictEqual(g[0].dx, 0); assert.strictEqual(g[0].dy, 36);
assert.strictEqual(g[0].sw, 1920); assert.strictEqual(g[0].sh, 720);
assert.ok(g[0].dy + g[0].dh <= m.MAP_H, 'inside map slot');
// map bandwidth top rung ~3.18 MB/s, ladder descending
assert.ok(Math.abs(m.mapLadderBytes(0) / 1048576 - 3.74) < 0.05, 'map top ' + m.mapLadderBytes(0)); // 0.4.7 full-slot atlas
for (var j = 1; j < m.MAP_LADDER.length; j++) assert.ok(m.mapLadderBytes(j) < m.mapLadderBytes(j - 1));
var mvs = m.layerVideoSize(g[0], 0, 'map');
assert.deepStrictEqual(mvs, [1088, 480]); // 0.4.7 always full slot
// status file format (theme waze.js: state/target/hosted===1)
assert.deepStrictEqual(m.statusObject(true, 'map', true), { state: 'showing', target: 'map', hosted: 1 });
assert.deepStrictEqual(m.statusObject(true, 'map', false), { state: 'showing', target: 'map' });
assert.deepStrictEqual(m.statusObject(false, 'map', false), { state: 'idle', target: 'map' });
console.log('map-target tests passed');

// map fill mode (default): centre-crop to slot aspect, fills 1088x480
g = m.geometry('crop', 'map', { crop: false, width: 140 });
assert.strictEqual(g.length, 1);
assert.strictEqual(g[0].dw, 1088); assert.strictEqual(g[0].dh, 480);
assert.strictEqual(g[0].dx, 0); assert.strictEqual(g[0].dy, 0);
assert.strictEqual(g[0].sw, 1632); assert.strictEqual(g[0].sh, 720);
assert.strictEqual(g[0].sx, 144); // sidebar kept: (1920-1632)/2, sides -15%
assert.deepStrictEqual(m.layerVideoSize(g[0], 0, 'map', 'crop'), [1088, 480]);
assert.ok(Math.abs(m.mapLadderBytes(0, 'crop') / 1048576 - 4.49) < 0.05, 'fill top ' + m.mapLadderBytes(0, 'crop'));
assert.ok(m.mapLadderBytes(0, 'crop') < 5.0 * 1048576, 'fill under ceiling with headroom');
for (var q = 1; q < m.MAP_FILL_LADDER.length; q++) assert.ok(m.mapLadderBytes(q, 'crop') < m.mapLadderBytes(q - 1, 'crop'));
// box sampling: half black / half white capture -> smooth mid-grey at boundary, no nearest aliasing step
var data2 = Buffer.alloc(W * H * 4);
for (var yy = 0; yy < H; yy++) for (var xx = 0; xx < W; xx++) { var v = xx < W / 2 ? 0 : 255, ii = (yy * W + xx) * 4; data2[ii] = data2[ii + 1] = data2[ii + 2] = v; data2[ii + 3] = 255; }
var img2 = { width: W, height: H, bgr: true, data: data2 };
var fgeo = m.geometry('crop', 'map', { crop: false, width: 140 })[0];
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

// HUD (0.3.0): geometry inside visible window, BMW speed corner kept clear
var hcfg = m.hudDefaults();
var hg = m.hudGeometry(hcfg);
// 0.4.12 default 120% zoom: wider than window (sides clip), near-full height, upper
assert.strictEqual(hcfg.sizePct, 160); assert.strictEqual(hcfg.dy, -10);
assert.ok(hg.map.dw > m.HUD_WIN.w && hg.map.dh > m.HUD_WIN.h, 'default 160% zoom fills+overflows height ' + hg.map.dw + 'x' + hg.map.dh);
assert.ok(hg.map.dy < m.HUD_WIN.y, 'default zoom centred upper, clips top/bottom');
// bandwidth: map fill top + HUD top under 5.5 MB/s ceiling with headroom
assert.deepStrictEqual(m.HUD_LADDER[0], [560, 280, 4], 'HUD atlas window-native');
assert.ok(Math.abs(m.hudBytes(0) / 1048576 - 0.90) < 0.02, 'hud top ' + m.hudBytes(0));
assert.ok(m.mapLadderBytes(0, 'crop') + m.hudBytes(0) < 5.5 * 1048576, 'total under ceiling');
for (var hi = 1; hi < m.HUD_LADDER.length; hi++) assert.ok(m.hudBytes(hi) < m.hudBytes(hi - 1));
// 0.4.14 budget: fps-only HUD degrade, HUD priority, recovery to top
m.HUD_LADDER.forEach(function (l) { assert.deepStrictEqual([l[0], l[1]], [560, 280], 'HUD atlas never shrinks'); });
var pickTop = m.pickBudget(10 * 1048576, 'map', 'crop', true);
assert.deepStrictEqual(pickTop, { ladder: 0, hud: 0 }, 'big cap = top rungs (recovery)');
var pickMid = m.pickBudget(4.0 * 1048576, 'map', 'crop', true);
assert.strictEqual(pickMid.hud, 0, 'map fps degraded before HUD fps');
assert.ok(pickMid.ladder > 0, 'map rung degraded under tight cap');
var pickLow = m.pickBudget(1.0 * 1048576, 'map', 'crop', true);
assert.ok(pickLow.hud > 0, 'HUD fps degraded only when map exhausted');
// nav heuristic (0.4.5 multi-feature): synthetic frames
var brightData = Buffer.alloc(W * H * 4, 220);
var darkData = Buffer.alloc(W * H * 4, 30);
function synthFrame(fill, rects) {
    var d = Buffer.alloc(W * H * 4);
    function paint(x, y, w, h, rgb) {
        for (var yy = Math.max(0, y); yy < Math.min(H, y + h); yy++)
            for (var xx = Math.max(0, x); xx < Math.min(W, x + w); xx++) {
                var i = (yy * W + xx) * 4;
                d[i] = rgb[2]; d[i + 1] = rgb[1]; d[i + 2] = rgb[0]; d[i + 3] = 255;
            }
    }
    paint(0, 0, W, H, fill);
    (rects || []).forEach(function (r) { paint(r[0], r[1], r[2], r[3], r[4]); });
    return { width: W, height: H, bgr: true, data: d };
}
// nav: dark-green uniform turn card + white arrow/text, light low-sat map + route line
var navFrame = synthFrame([225, 228, 220], [
    [140, 24, 510, 300, [8, 62, 44]],            // turn card block
    [220, 80, 90, 120, [245, 245, 245]],         // arrow
    [360, 90, 220, 42, [245, 245, 245]],         // distance text
    [360, 160, 180, 30, [230, 230, 230]],
    [700, 0, 1120, 720, [232, 234, 226]],        // map body
    [900, 0, 26, 720, [70, 130, 240]],           // route line (thin, saturated)
    [700, 300, 1120, 18, [200, 202, 196]]        // road
]);
assert.strictEqual(m.navLikely(navFrame, hcfg), true, 'nav frame shows HUD ' + JSON.stringify(m.navFeatures(navFrame, hcfg)));
// night nav: dark card + dark low-sat map still shows
var nightNav = synthFrame([28, 32, 40], [
    [140, 24, 510, 300, [6, 52, 38]],
    [220, 80, 90, 120, [245, 245, 245]],
    [360, 90, 220, 42, [245, 245, 245]],
    [700, 0, 1120, 720, [30, 36, 46]],
    [900, 0, 26, 720, [70, 130, 240]]
]);
assert.strictEqual(m.navLikely(nightNav, hcfg), true, 'night nav shows HUD');
// home screen: dark blue wallpaper + saturated icon grid (the 0.4.4 false trigger)
var homeRects = [], iconCols = [[40, 200, 80], [245, 245, 245], [60, 170, 90], [50, 210, 110], [240, 120, 160], [90, 90, 200], [240, 180, 40], [200, 60, 60]];
for (var row = 0; row < 2; row++) for (var col = 0; col < 5; col++)
    homeRects.push([330 + col * 300, 110 + row * 300, 150, 150, iconCols[(row * 5 + col) % iconCols.length]]);
var homeFrame = synthFrame([18, 34, 86], homeRects);
assert.strictEqual(m.navLikely(homeFrame, hcfg), false, 'home grid hides HUD ' + JSON.stringify(m.navFeatures(homeFrame, hcfg)));
// music page: saturated album art + bright controls
var musicFrame = synthFrame([24, 24, 30], [
    [300, 90, 520, 520, [210, 70, 130]],
    [950, 180, 700, 60, [240, 240, 240]],
    [950, 420, 700, 26, [120, 120, 130]]
]);
assert.strictEqual(m.navLikely(musicFrame, hcfg), false, 'music page hides HUD');
// dark wallpaper only: no card text structure
assert.strictEqual(m.navLikely(synthFrame([16, 28, 70], []), hcfg), false, 'dark wallpaper hides HUD');
assert.strictEqual(m.navLikely({ width: W, height: H, bgr: true, data: brightData }, hcfg), false, 'bright screen hides HUD');
// crush: dark luma -> 0, chroma neutral; bright untouched
var ca = Buffer.alloc(8 * 8 * 1.5, 200);
for (var ci = 0; ci < 64; ci++) ca[ci] = ci < 32 ? 30 : 200;
m.crushBlack(ca, 8, 8, 48);
assert.strictEqual(ca[0], 0); assert.strictEqual(ca[63], 200);
assert.strictEqual(ca[64], 128, 'crushed chroma neutral');
// composite: black background, crops painted, corners rounded black
var hudImg = { width: W, height: H, bgr: true, data: brightData };
var hatlas = m.toHUDAtlas(hudImg, hcfg, 560, 280, null, {});
assert.strictEqual(hatlas.length, 560 * 280 * 1.5);
assert.strictEqual(hatlas[0], 0, 'rounded corner black');
assert.ok(hatlas[140 * 560 + 500] > 150, 'map crop painted bright Y=' + hatlas[140 * 560 + 500]);
assert.ok(hatlas[260 * 560 + 10] > 150, 'bottom-left painted (0.4.11 no mask) Y=' + hatlas[260 * 560 + 10]);
// 0.4.11 whole interface: src = content rect, contain aspect preserved
assert.deepStrictEqual(m.hudSrcRect(hcfg), { sx: 140, sy: 0, sw: 1780, sh: 720 });
assert.ok(Math.abs(hg.map.dw / hg.map.dh - 1780 / 720) < 0.02, 'hud contain aspect ' + hg.map.dw + 'x' + hg.map.dh);
assert.ok(hg.map.dw > m.HUD_WIN.w, 'default zoom wider than window (clip)');
var hcfg100 = m.hudDefaults(); hcfg100.sizePct = 100; hcfg100.dy = 0;
assert.strictEqual(m.hudGeometry(hcfg100).map.dw, m.HUD_WIN.w, '100% whole interface full width');
// perf: HUD composite
var t2 = Date.now(), N3 = 20, hscratch = {};
for (var k3 = 0; k3 < N3; k3++) hatlas = m.toHUDAtlas(hudImg, hcfg, 560, 280, hatlas, hscratch);
console.log('hud composite 560x280: ' + ((Date.now() - t2) / N3).toFixed(1) + ' ms/frame (host CPU)');
console.log('hud tests passed');

// sidebar crop (0.3.1): default crops 140px dock, geometry excludes it
assert.deepStrictEqual(m.sidebarDefaults(), { crop: true, width: 140 });
assert.deepStrictEqual(m.contentRect(), { sx: 140, sy: 0, sw: 1780, sh: 720 });
assert.deepStrictEqual(m.contentRect({ crop: false, width: 140 }), { sx: 0, sy: 0, sw: 1920, sh: 720 });
g = m.geometry('crop', 'map'); // default: sidebar off
assert.strictEqual(g[0].sx, 214); assert.strictEqual(g[0].sw, 1632); assert.strictEqual(g[0].sh, 720);
assert.ok(g[0].sx >= 140 && g[0].sx + g[0].sw <= 1920, 'map fill excludes sidebar');
g = m.geometry('contain', 'map');
assert.strictEqual(g[0].sx, 140); assert.strictEqual(g[0].sw, 1780);
assert.strictEqual(g[0].dw, 1088); assert.strictEqual(g[0].dh, 440); assert.strictEqual(g[0].dy, 20);
g = m.geometry('contain', 'panel');
assert.strictEqual(g[0].sx, 140); assert.strictEqual(g[0].sw, 1780);
assert.ok(g[0].dy + g[0].dh <= m.GEAR.y0, 'panel contain above bottom strip');
g = m.geometry('crop', 'panel');
assert.strictEqual(g.length, 3);
g.forEach(function (r) {
    assert.ok(r.sx >= 140, 'panel crop source excludes sidebar');
    var coversGear = r.dx < m.GEAR.x1 && r.dx + r.dw > m.GEAR.x0 && r.dy + r.dh > m.GEAR.y0;
    assert.ok(!coversGear, 'panel crop must not cover gear window');
});
// adjustable width
g = m.geometry('contain', 'map', { crop: true, width: 200 });
assert.strictEqual(g[0].sx, 200); assert.strictEqual(g[0].sw, 1720);
// HUD crops corrected for sidebar: turn card left edge clamped to content
var hcfg2 = m.hudDefaults();
assert.deepStrictEqual(m.hudCropRect(hcfg2, 'turn'), { sx: 140, sy: 24, sw: 560, sh: 255 });
assert.deepStrictEqual(m.hudCropRect(hcfg2, 'map'), { sx: 700, sy: 0, sw: 1120, sh: 720 });
hcfg2.sidebarCrop = false;
assert.deepStrictEqual(m.hudCropRect(hcfg2, 'turn'), { sx: 130, sy: 24, sw: 570, sh: 255 });
// bandwidth unchanged by sidebar crop (same ladders)
assert.ok(m.mapLadderBytes(0, 'crop') + m.hudBytes(0) < 5.5 * 1048576, 'total under ceiling after sidebar crop');
console.log('sidebar tests passed');

// persisted config (0.4.0): defaults, cleaning, save/load round-trip
var dflt = m.configDefaults();
assert.strictEqual(dflt.target, 'map'); assert.strictEqual(dflt.hud, 'on', '0.4.17 HUD default always-on');
assert.strictEqual(dflt.sidebar, 'crop'); assert.strictEqual(dflt.hudSize, 160); assert.strictEqual(dflt.hudY, -10);
var cleaned = m.cleanConfig({ enabled: false, target: 'panel', mode: 'contain', sidebar: 'keep',
    hud: 'on', hudSize: 500, hudX: -999, hudY: 20, junk: 1 });
assert.strictEqual(cleaned.enabled, false); assert.strictEqual(cleaned.target, 'panel');
assert.strictEqual(cleaned.hudSize, 240); assert.strictEqual(cleaned.hudX, -200);
assert.strictEqual(cleaned.junk, undefined);
assert.deepStrictEqual(m.cleanConfig(null), dflt);
assert.deepStrictEqual(m.cleanConfig({ target: 'bogus', hud: 'bogus' }).target, 'map');
assert.strictEqual(m.cleanConfig({ hud: 'bogus' }).hud, 'on', 'bogus hud falls back to always-on');
assert.strictEqual(m.cleanConfig({ hud: 'auto' }).hud, 'auto', 'auto still selectable');
console.log('config tests passed');

// startup regression (0.4.1): strict-mode implicit globals crashed the tool
// before the control socket existed -> settings app said "tool not running"
var src = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(/var hudIdx = 0/.test(src), 'hudIdx declared');
assert.ok(!/process\.exit\(1\)/.test(src.split('function main()')[1] || ''), 'main must not exit on conflict/render errors');
console.log('startup regression tests passed');

// 0.4.2: HUD nav hysteresis — boundary flicker must not toggle visibility
var ng = null, t = 100000;
ng = m.navGate(ng, true, t); assert.strictEqual(ng.shown, false, 'one nav frame does not show');
ng = m.navGate(ng, false, t + 200); assert.strictEqual(ng.shown, false);
ng = m.navGate(ng, true, t + 400); ng = m.navGate(ng, true, t + 600);
assert.strictEqual(ng.shown, false, 'two agreeing frames still hold');
ng = m.navGate(ng, true, t + 800); assert.strictEqual(ng.shown, false, '0.4.7: three frames not enough');
ng = m.navGate(ng, true, t + 1000); assert.strictEqual(ng.shown, true, 'four agreeing frames show');
// alternating boundary samples never hide a shown HUD
for (var f = 0; f < 20; f++) ng = m.navGate(ng, f % 2 === 0, t + 1000 + f * 200);
assert.strictEqual(ng.shown, true, 'alternating samples do not flicker HUD off');
// 0.4.16 sustained non-nav hides only after 4s sustained + 10s min shown
// (shown at t+1000; brief moving-map flaps while driving must not blink)
ng = m.navGate(ng, false, t + 2000); ng = m.navGate(ng, false, t + 2200); ng = m.navGate(ng, false, t + 2400);
assert.strictEqual(ng.shown, true, 'min show time holds HUD');
ng = m.navGate(ng, true, t + 2600); // flap recovers: miss timer resets
ng = m.navGate(ng, false, t + 5000); ng = m.navGate(ng, false, t + 8000);
assert.strictEqual(ng.shown, true, 'non-nav under 4s sustained holds');
ng = m.navGate(ng, false, t + 11200);
assert.strictEqual(ng.shown, false, 'sustained non-nav 4s+ after min time hides');
// brief veto spikes while driving do not hide; sustained veto hides
var ngv = null;
for (var vi = 0; vi < 4; vi++) ngv = m.navGate(ngv, true, t + vi * 200);
assert.strictEqual(ngv.shown, true);
ngv = m.navGate(ngv, false, t + 12000, true); ngv = m.navGate(ngv, false, t + 13000, true);
assert.strictEqual(ngv.shown, true, 'veto spike <2.5s holds HUD');
ngv = m.navGate(ngv, true, t + 13500, false);
ngv = m.navGate(ngv, false, t + 14000, true); ngv = m.navGate(ngv, false, t + 16600, true);
assert.strictEqual(ngv.shown, false, 'veto sustained 2.5s+ hides');
// 0.4.2: map producer layer must carry hosted flag; unchanged config push must not rebuild layers
var src = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(src.indexOf('opts.hosted = true') >= 0, 'map layer hosted flag');
assert.ok(src.indexOf('unchanged config must not rebuild') >= 0, 'applyConfig no-op guard');
console.log('0.4.2 host/hysteresis tests passed');

// 0.4.3: brightness gain, HUD black stays pure, config compat, MAP_SLOT origin
assert.strictEqual(m.brightnessLuts(100), null, '100% is no-op');
var lut150 = m.brightnessLuts(150);
assert.strictEqual(lut150.y[0], 0, 'black stays black at 150%');
assert.strictEqual(lut150.y[100], 150);
assert.strictEqual(lut150.y[200], 255, 'highlights clip');
assert.strictEqual(lut150.c[128], 128, 'neutral chroma stays neutral');
assert.strictEqual(m.brightnessLuts(50).y[100], 50);
// cluster conversion applies gain (grey 100 -> ~150 at 150%, -> 50 at 50%)
var greyData = Buffer.alloc(W * H * 4, 100);
var greyImg = { width: W, height: H, bgr: true, data: greyData };
var ggeo = m.geometry('crop', 'map')[0];
assert.ok(Math.abs(m.toYUVAtlas(greyImg, ggeo, 1088, 480, null, 150)[240 * 1088 + 544] - 150) <= 2, 'cluster 150%');
assert.ok(Math.abs(m.toYUVAtlas(greyImg, ggeo, 1088, 480, null, 50)[240 * 1088 + 544] - 50) <= 2, 'cluster 50%');
assert.ok(Math.abs(m.toYUVAtlas(greyImg, ggeo, 1088, 480, null)[240 * 1088 + 544] - 100) <= 2, 'cluster default 100%');
// HUD: crush first, then gain — background and crushed pixels stay pure black even at 150%
var hcfg3 = m.hudDefaults(); hcfg3.brightness = 150;
var hatlas3 = m.toHUDAtlas({ width: W, height: H, bgr: true, data: brightData }, hcfg3, 448, 224, null, {});
assert.strictEqual(hatlas3[0], 0, 'HUD corner pure black at 150%');
assert.strictEqual(hatlas3[223 * 448 + 10], 0, 'HUD BMW corner pure black at 150%');
var darkHud = m.toHUDAtlas({ width: W, height: H, bgr: true, data: darkData }, hcfg3, 448, 224, null, {});
assert.strictEqual(darkHud[112 * 448 + 400], 0, 'crushed dark stays 0 after gain (no grey wash)');
// config compat: old config without brightness defaults 100; range clamped
assert.strictEqual(m.cleanConfig({}).brightness, 100);
assert.strictEqual(m.cleanConfig({}).hudBrightness, 100);
assert.strictEqual(m.cleanConfig({ brightness: 999, hudBrightness: 1 }).brightness, 150);
assert.strictEqual(m.cleanConfig({ brightness: 999, hudBrightness: 1 }).hudBrightness, 50);
assert.strictEqual(m.configDefaults().brightness, 100);
// map layer origin = map target origin (0,0): slot itself sits at panel
// (416,120) via cluster-render; x=416 inside slot double-counted offset
// (in-car picture right-shifted, black left block = 416-src_x px)
assert.strictEqual(m.MAP_X, 0); assert.strictEqual(m.MAP_Y, 0);
var src3 = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(src3.indexOf('mapLayerRect()') >= 0, '0.4.7 map layer always full MAP_SLOT');
assert.ok(src3.indexOf('host retry') >= 0, 'host retry fallback present');
assert.ok(src3.indexOf('onlyBrightness') >= 0, 'brightness-only config must not rebuild layers');
// perf: brightness folded into conversion, no extra pass
var t3 = Date.now(), N4 = 20, batlas = null;
for (var k4 = 0; k4 < N4; k4++) batlas = m.toYUVAtlas(img2, fgeo, 1088, 480, batlas, 130);
console.log('fill convert 1088x480 + brightness130: ' + ((Date.now() - t3) / N4).toFixed(1) + ' ms/frame (host CPU)');
console.log('0.4.3 brightness/host tests passed');

// 0.4.4 gate parsing + dock fallback
assert.strictEqual(m.gateFront('PROJECTED'), true);
assert.strictEqual(m.gateFront('NATIVE'), false);
assert.strictEqual(m.gateFront(0), true);
assert.strictEqual(m.gateFront({ screenOwner: 1 }), false);
assert.strictEqual(m.gateFront({ value: 'PROJECTED' }), true);
assert.strictEqual(m.gateFront({ owner: 'NATIVE' }), false);
assert.strictEqual(m.gateFront({ x: 1 }), null);
assert.strictEqual(m.gateFront(null), null);
console.log('gate tests passed');

// 0.4.6 strict foreground verdict: CarPlay dock vs BMW native pages.
// CarPlay home/nav: dark dock, saturated icon stack x40..100 in >=3 bands,
// bright time/status at dock top, content right of dock.
function carplayFrame(content) {
    var rects = [[0, 0, 140, 720, [12, 12, 16]], // dock column stays near-black
                 [28, 18, 84, 34, [245, 245, 245]], [36, 58, 68, 22, [235, 235, 235]]]; // time/status
    var cols = [[40, 200, 80], [245, 245, 245], [60, 170, 90], [240, 120, 160], [50, 160, 240]];
    for (var b = 0; b < 5; b++) rects.push([40, 120 + b * 118, 60, 60, cols[b]]);
    return synthFrame(content, rects);
}
var cpHome = carplayFrame([18, 34, 86]);
assert.strictEqual(m.frontVerdict(cpHome), 'carplay', 'CarPlay home ' + JSON.stringify(m.dockFeatures(cpHome)));
var cpNav = carplayFrame([225, 228, 220]);
assert.strictEqual(m.frontVerdict(cpNav), 'carplay', 'CarPlay nav (light map) ' + JSON.stringify(m.dockFeatures(cpNav)));
assert.strictEqual(m.dockLikely(cpHome), true);
// BMW native settings: dark page, monochrome left rail, header separator
// line spanning the width, setting rows — the 0.4.5 false-mirror page
var bmwSettings = synthFrame([16, 20, 28], [
    [40, 28, 60, 44, [240, 240, 240]],            // home icon
    [200, 24, 300, 40, [235, 235, 235]],          // title text block
    [0, 96, 1920, 4, [150, 155, 165]],            // header separator line
    [300, 150, 1500, 70, [34, 40, 52]], [300, 260, 1500, 70, [34, 40, 52]],
    [300, 370, 1500, 70, [34, 40, 52]], [300, 480, 1500, 70, [34, 40, 52]],
    [1100, 165, 240, 40, [70, 150, 235]]          // blue toggle (right side, not dock)
]);
assert.strictEqual(m.frontVerdict(bmwSettings), 'native', 'BMW settings vetoed ' + JSON.stringify(m.dockFeatures(bmwSettings)));
assert.strictEqual(m.dockLikely(bmwSettings), false);
// BMW native menu: dark tiles + blue highlights, no saturated dock stack
var bmwMenu = synthFrame([14, 18, 26], [
    [40, 28, 60, 44, [240, 240, 240]],
    [0, 96, 1920, 4, [150, 155, 165]],
    [260, 150, 420, 240, [30, 44, 70]], [720, 150, 420, 240, [26, 34, 50]],
    [1180, 150, 420, 240, [26, 34, 50]], [260, 430, 420, 240, [26, 34, 50]],
    [720, 430, 420, 240, [30, 44, 70]]
]);
assert.strictEqual(m.frontVerdict(bmwMenu), 'native', 'BMW menu vetoed');
// saturated blobs but only one band / no time zone: unsure, never shows
var weakDock = synthFrame([20, 24, 34], [[40, 300, 60, 60, [40, 200, 80]]]);
assert.notStrictEqual(m.frontVerdict(weakDock), 'carplay', 'weak signature does not show');
assert.strictEqual(m.dockLikely({ width: W, height: H, data: Buffer.alloc(W * H * 4) }), false, 'black frame hides');
// frontGate hysteresis: slow in (4), fast out (3 misses, native double),
// boundary alternation never flickers either way
var fg = null, ft = 200000;
for (var e = 0; e < 3; e++) fg = m.frontGate(fg, 'carplay', ft + e * 700);
assert.strictEqual(fg.shown, false, 'three probes do not enter');
fg = m.frontGate(fg, 'unsure', ft + 2100);
for (var e2 = 0; e2 < 3; e2++) fg = m.frontGate(fg, 'carplay', ft + 2800 + e2 * 700);
assert.strictEqual(fg.shown, false, 'unsure resets entry streak');
fg = m.frontGate(fg, 'carplay', ft + 4900);
assert.strictEqual(fg.shown, true, 'four consecutive carplay probes enter');
// alternating boundary frames while shown: no flicker off
for (var a = 0; a < 20; a++) fg = m.frontGate(fg, a % 2 ? 'unsure' : 'carplay', ft + 6000 + a * 200);
assert.strictEqual(fg.shown, true, 'alternating boundary does not flicker');
fg = m.frontGate(fg, 'carplay', ft + 10500); // clear accumulated miss
// native page appears: hides fast after min hold (2 native frames = 4 miss)
fg = m.frontGate(fg, 'native', ft + 11000);
assert.strictEqual(fg.shown, true, 'one native frame held by hysteresis');
fg = m.frontGate(fg, 'native', ft + 11200);
assert.strictEqual(fg.shown, false, 'sustained native hides');
// unsure sustained also hides, slower
fg = null;
for (var e3 = 0; e3 < 4; e3++) fg = m.frontGate(fg, 'carplay', ft + 20000 + e3 * 700);
assert.strictEqual(fg.shown, true);
fg = m.frontGate(fg, 'unsure', ft + 24000); fg = m.frontGate(fg, 'unsure', ft + 24200);
assert.strictEqual(fg.shown, true, 'two unsure frames hold');
fg = m.frontGate(fg, 'unsure', ft + 24400);
assert.strictEqual(fg.shown, false, 'three unsure frames hide');
// main wiring: fallback armed only after gate silence, fresh NATIVE wins
var src6 = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(src6.indexOf('fallbackArmed') >= 0 && src6.indexOf('25000') >= 0, 'fallback gate-silence arming');
assert.ok(src6.indexOf("frontSource: frontSource()") >= 0, 'diag front source');
console.log('0.4.6 foreground verdict/hysteresis tests passed');

// 0.4.9 HUD map full-width: no turn card, map spans whole HUD width
// (448 atlas), aspect kept via trimmed src, only bottom-left BMW
// speed/limit corner masked black, no left black half
var hcfg6 = m.hudDefaults(), hg6 = m.hudGeometry(hcfg6);
assert.strictEqual(hg6.turn, undefined, 'no turn rect in HUD geometry');
assert.ok(hg6.map.dw > m.HUD_WIN.w, 'default HUD zoom overflows window');
assert.ok(hg6.map.dx < m.HUD_WIN.x, 'zoom centred, left clips');
var src6b = m.hudSrcRect(hcfg6);
assert.deepStrictEqual(src6b, { sx: 140, sy: 0, sw: 1780, sh: 720 }, '0.4.11 whole interface src');
assert.ok(Math.abs(hg6.map.dw / hg6.map.dh - src6b.sw / src6b.sh) < 0.02, 'whole-interface aspect preserved ' + src6b.sw + 'x' + src6b.sh);
var seamAtlas = m.toHUDAtlas({ width: W, height: H, bgr: true, data: brightData }, hcfg6, 560, 280, null, {});
var seamRow = 60 * 560;
for (var sx6 = 10; sx6 <= 550; sx6 += 10)
    assert.ok(seamAtlas[seamRow + sx6] > 150, 'full-width column ' + sx6 + ' painted Y=' + seamAtlas[seamRow + sx6]);
assert.ok(seamAtlas[260 * 560 + 520] > 150, 'bottom-right painted');
assert.ok(seamAtlas[260 * 560 + 40] > 150, '0.4.11 bottom-left painted, no mask');
// smaller size centres, still aspect-true src
var hcfg6s = m.hudDefaults(); hcfg6s.sizePct = 50;
var hg6s = m.hudGeometry(hcfg6s);
assert.strictEqual(hg6s.map.dw, 280); assert.ok(hg6s.map.dx > m.HUD_WIN.x, '50% centred');
console.log('0.4.11 HUD whole-interface tests passed');

// 0.4.7: strict HUD auto — saturated red music page vetoed + instant hide
var redMusic = synthFrame([235, 235, 235], [
    [140, 0, 1100, 720, [225, 30, 35]],          // big saturated red field
    [1300, 120, 480, 480, [245, 245, 245]],      // white album block
    [300, 90, 500, 60, [245, 245, 245]]
]);
assert.strictEqual(m.navVeto(redMusic, hcfg), true, 'red music veto ' + JSON.stringify(m.navFeatures(redMusic, hcfg)));
assert.strictEqual(m.navLikely(redMusic, hcfg), false, 'red music hides HUD');
var ng7 = { shown: true, streak: 0, since: 1000 };
ng7 = m.navGate(ng7, false, 1500, true);
assert.strictEqual(ng7.shown, true, '0.4.16: veto no longer instant (driving flap)');
ng7 = m.navGate(ng7, false, 12000, true);
assert.strictEqual(ng7.shown, false, 'sustained veto after min-hold hides');
// nav still shows under strict gates (day + night)
assert.strictEqual(m.navLikely(navFrame, hcfg), true, 'strict: day nav shows');
assert.strictEqual(m.navLikely(nightNav, hcfg), true, 'strict: night nav shows');
assert.strictEqual(m.navLikely(homeFrame, hcfg), false, 'strict: home hides');
// 0.4.7: map layer always full slot; contain letterbox inside atlas, centred
assert.deepStrictEqual(m.mapLayerRect(), { x: 0, y: 0, w: 1088, h: 480, vw: 1088, vh: 480 });
m.MAP_LADDER.concat(m.MAP_FILL_LADDER).forEach(function (l) {
    assert.strictEqual(l[0], 1088); assert.strictEqual(l[1], 480, 'every rung full slot');
});
var cgeo7 = m.geometry('contain', 'map')[0]; // 1088x440 at dy20
var catlas7 = m.toMapAtlas({ width: W, height: H, bgr: true, data: brightData }, cgeo7, null, {}, 100);
assert.strictEqual(catlas7.length, 1088 * 480 * 1.5);
assert.strictEqual(catlas7[5 * 1088 + 544], 0, 'contain top letterbox black inside atlas');
assert.ok(catlas7[240 * 1088 + 10] > 150, 'contain fills slot width edge-to-edge (no left black)');
assert.ok(catlas7[240 * 1088 + 1078] > 150, 'contain fills right edge');
assert.ok(catlas7[459 * 1088 + 544] > 150, 'contain bottom row painted');
assert.strictEqual(catlas7[475 * 1088 + 544], 0, 'contain bottom letterbox black');
// crop/fill: whole slot painted, aspect preserved end to end
var fgeo7 = m.geometry('crop', 'map')[0];
assert.ok(Math.abs(fgeo7.dw / fgeo7.dh - fgeo7.sw / fgeo7.sh) < 0.01, 'map fill aspect preserved');
assert.ok(Math.abs(cgeo7.dw / cgeo7.dh - cgeo7.sw / cgeo7.sh) < 0.01, 'map contain aspect preserved');
var fatlas7 = m.toMapAtlas({ width: W, height: H, bgr: true, data: brightData }, fgeo7, null, {}, 100);
assert.ok(fatlas7[2 * 1088 + 2] > 150 && fatlas7[477 * 1088 + 1085] > 150, 'fill paints slot corners');
// HUD aspect chain: layer/window/atlas ratios all 2:1, rects match crops
assert.ok(Math.abs(m.HUD_WIN.w / m.HUD_WIN.h - m.HUD_LADDER[0][0] / m.HUD_LADDER[0][1]) < 0.001, 'HUD window/atlas aspect');
assert.strictEqual(m.HUD_LADDER[0][0], m.HUD_WIN.w, 'atlas native width, no upscale');
console.log('0.4.7 strict HUD + map slot alignment tests passed');

// 0.4.10 host alignment: simulate theme _mapHostRect src crops (Aero hole
// 640,215,640x445 no aim; Cavallino 1100,40,680x505 aim .5,.5) over a
// bright full-slot atlas; every hole pixel must be picture, no black left
function hostSrc(hole, inset, aim) {
    var r = { x: hole[0] + inset, y: hole[1] + inset, w: hole[2] - 2 * inset, h: hole[3] - 2 * inset };
    if (aim) {
        var aspect = r.w / r.h;
        var sw = Math.min(1088 / 2 / Math.max(aim[0], 1 - aim[0]), 480 / 2 / Math.max(aim[1], 1 - aim[1]) * aspect);
        r.src_w = Math.round(sw); r.src_h = Math.round(sw / aspect);
        r.src_x = Math.max(0, Math.min(1088 - r.src_w, Math.round(544 - aim[0] * sw)));
        r.src_y = Math.max(0, Math.min(480 - r.src_h, Math.round(240 - aim[1] * sw / aspect)));
    } else {
        var k = Math.max(1, r.w / 1088, r.h / 480);
        r.src_w = Math.min(1088, Math.round(r.w / k)); r.src_h = Math.min(480, Math.round(r.h / k));
        var clamp = function (v, hi) { return Math.max(0, Math.min(hi, Math.round(v))); };
        r.src_x = clamp(r.x + r.w / 2 - 416 - r.src_w / 2, 1088 - r.src_w);
        r.src_y = clamp(r.y + r.h / 2 - 120 - r.src_h / 2, 480 - r.src_h);
    }
    return r;
}
[['crop'], ['contain']].forEach(function (md) {
    var at = m.toMapAtlas({ width: W, height: H, bgr: true, data: brightData }, m.geometry(md[0], 'map')[0], null, {}, 100);
    [[640, 215, 640, 445], null, [1100, 40, 680, 505], [0.5, 0.5]].reduce(function (acc, v, i, a) { if (i % 2 === 0) acc.push([v, a[i + 1]]); return acc; }, [])
    .forEach(function (pair) {
        var r = hostSrc(pair[0], 0, pair[1]);
        for (var yy = Math.max(r.src_y + 5, 25); yy < Math.min(r.src_y + r.src_h - 5, 455); yy += 40) // contain letterbox rows excluded
            for (var xx = r.src_x + 2; xx < r.src_x + r.src_w - 2; xx += 40)
                assert.ok(at[yy * 1088 + xx] > 150, md[0] + ' hole ' + pair[0] + ' pixel ' + xx + ',' + yy + ' painted');
    });
});
console.log('0.4.10 map host alignment tests passed');

// 0.4.12 zoom clip: 160% geometry overflows, atlas fully painted, no shift-back
var hcfgZ = m.hudDefaults(); hcfgZ.sizePct = 160;
var hgZ = m.hudGeometry(hcfgZ);
assert.ok(hgZ.map.dw >= 890 && hgZ.map.dx < m.HUD_WIN.x - 100, '160% zoom overflow ' + JSON.stringify(hgZ.map));
var zatlas = m.toHUDAtlas({ width: W, height: H, bgr: true, data: brightData }, hcfgZ, 560, 280, null, {});
assert.ok(zatlas[140 * 560 + 5] > 150 && zatlas[140 * 560 + 554] > 150, 'zoom clip paints both edges');
assert.strictEqual(m.cleanConfig({ hudSize: 240 }).hudSize, 240);
assert.strictEqual(m.hudDefaults().sizePct, 160, '0.4.14 default HUD fills visible height');
var hgMax = m.hudGeometry(Object.assign(m.hudDefaults(), { sizePct: 240 }));
assert.ok(hgMax.map.dh > m.HUD_WIN.h && hgMax.map.dw > m.HUD_WIN.w, '240% zoom overflows both axes ' + JSON.stringify(hgMax.map));
assert.strictEqual(m.cleanConfig({ hudY: 0 }).hudY, 0, 'explicit hudY 0 kept');
console.log('0.4.12 HUD zoom/clarity tests passed');

// 0.4.13 hosted-but-shown-nowhere (ID8 photo Dec 23): status must not claim hosted,
// producer layer carries klass content z 1 like the themes that host above BMW's pentagon
assert.ok(src.indexOf('ev.shown !== 0') >= 0, 'hosted requires shown');
assert.ok(src.indexOf("opts.klass = 'content'; opts.z = 0") >= 0, 'producer klass/z0 like Waze');
console.log('0.4.13 host shown tests passed');

// 0.4.16 anti-blink wiring: partial rebuilds + budget coalesce + capture tolerance
var src16 = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(src16.indexOf('buildLayers({ hud: true })') >= 0, 'host retry keeps HUD layer');
assert.ok(src16.indexOf('pendingBudget') >= 0 && src16.indexOf('20000 - (Date.now() - lastBudgetRebuildAt)') >= 0, 'budget rebuild coalesced 20s');
assert.ok(src16.indexOf('captureFails >= 3') >= 0, 'single capture drop does not blank');
console.log('0.4.16 anti-blink tests passed');

// 0.4.18 background-map arbitration: per-surface source + background fallback
assert.deepStrictEqual(m.desiredSources({}, true), { cluster: true, hud: true }, 'default mirror both, foreground');
assert.deepStrictEqual(m.desiredSources({}, false), { cluster: false, hud: false }, 'background: both yield to background map');
assert.deepStrictEqual(m.desiredSources({ clusterSource: 'bgmap' }, true), { cluster: false, hud: true }, 'cluster bgmap, HUD mirror');
assert.deepStrictEqual(m.desiredSources({ hudSource: 'bgmap' }, true), { cluster: true, hud: false }, 'HUD bgmap, cluster mirror');
assert.deepStrictEqual(m.desiredSources({ clusterSource: 'bgmap', hudSource: 'bgmap' }, true), { cluster: false, hud: false });
assert.deepStrictEqual(m.desiredSources({ enabled: false }, true), { cluster: false, hud: false });
assert.deepStrictEqual(m.desiredSources({ hud: 'off' }, true), { cluster: true, hud: false });
assert.strictEqual(m.cleanConfig({ clusterSource: 'bogus' }).clusterSource, 'mirror');
assert.strictEqual(m.cleanConfig({ hudSource: 'bgmap' }).hudSource, 'bgmap');
assert.strictEqual(m.configDefaults().clusterSource, 'mirror');
var src18 = require('fs').readFileSync(__dirname + '/../native/carplay-mirror/mirror.js', 'utf8');
assert.ok(src18.indexOf("bgMapPresent() && !mapActive") >= 0, 'status file yielded to waze-on-cluster');
assert.ok(src18.indexOf("fs.existsSync('/var/opt/waze-on-cluster/current') ||") < 0, 'waze coexistence no longer refused');
console.log('0.4.18 background map arbitration tests passed');
