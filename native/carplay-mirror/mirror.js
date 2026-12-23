#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
'use strict';
/**
 * carplay-mirror — whole CarPlay interface mirrored to the iDrive 7 cluster.
 *
 * Pipeline (all on the head unit, root, Node 8):
 *   winston-grabber -s center -n 1 <tmp>   -> raw BGRA 1920x720 centre screen
 *   -> downscale + BT.601 YUV420 atlas     -> cluster-render video layer
 * Default target 'map' (1088x480 slot): the whole screen contain-fit into
 * the slot, so Cluster Themes host it into their existing map window (same
 * channel as Waze-on-cluster; we write its status file, see below) and the
 * theme frame/readouts draw over it. Target 'panel' keeps the old
 * full-cluster mirror (contain/crop) for use without a theme.
 * Gate: CarPlayManager.onScreenChange (SOME/IP); mirror only while PROJECTED,
 * hide every layer otherwise so the stock cluster returns. No layout/format
 * detection: map, music, phone and the app grid all mirror.
 *
 * Gear-letter window: BMW draws a black box when a full-screen layer covers
 * x1380..1460 in the bottom strip (y>=652). The mirror therefore never paints
 * that rectangle: in crop mode the bottom strip is two extra video layers
 * (left of and right of the window); in contain mode the picture ends above
 * the strip. No speed overlay/companion app: in contain mode the stock
 * bottom strip stays visible (speed/gear from the factory cluster / HUD).
 */
var fs = require('fs');
var path = require('path');
var execFile = require('child_process').execFile;

var PANEL_W = 1920, PANEL_H = 720;
var GEAR = { x0: 1380, x1: 1460, y0: 652 };          // keep uncovered (black-box guard)
var CTL_SOCK = '/dev/shm/carplay-mirror/ctl.sock';
var MAP_W = 1088, MAP_H = 480;                       // cluster-render map slot
var STATUS_PATH = '/run/waze-on-cluster/status.json'; // theme waze.js reads this

/* Quality ladder: [videoW, videoH, fps]. Atlas bytes/frame = w*h*1.5.
 * Budget: stay under ~4.6 MB/s of the ~5.5 MB/s cluster-render ceiling. */
var LADDER = [
    [1280, 480, 5],    // 0.92 MB/frame -> 4.61 MB/s
    [1152, 432, 5],    // 0.75 MB/frame -> 3.73 MB/s
    [960, 360, 5],     // 0.52 MB/frame -> 2.59 MB/s
    [960, 360, 3],
    [768, 288, 3]
];
function ladderBytes(i) { var l = LADDER[i]; return l[0] * l[1] * 1.5 * l[2]; }
/* Map-target ladder: whole 1920x720 contain-fit into the 1088x480 slot is
 * 1088x408 centred; atlas at slot size, ~3.18 MB/s at the top rung. */
var MAP_LADDER = [
    [1088, 408, 5],    // 0.64 MB/frame -> 3.18 MB/s
    [960, 360, 5],
    [832, 312, 5],
    [832, 312, 3],
    [640, 240, 3]
];
function mapLadderBytes(i) { var l = MAP_LADDER[i]; return l[0] * l[1] * 1.5 * l[2]; }
function ladderFor(target) { return target === 'map' ? MAP_LADDER : LADDER; }
function bytesFor(target, i) { return target === 'map' ? mapLadderBytes(i) : ladderBytes(i); }

/* waze-on-cluster-compatible status (theme shared/waze.js): rewritten ~1/s,
 * stale >10 s means not running. hosted:1 only while cluster-render hosts
 * our map layer into the theme window; the theme opens its hole on
 * state 'showing' + hosted. */
function statusObject(showing, target, hosted) {
    var o = { state: showing ? 'showing' : 'idle', target: target };
    if (hosted) o.hosted = 1;
    return o;
}

/* Display geometry per fit mode. Returns list of {dx,dy,dw,dh, sx,sy,sw,sh}
 * display rect on the 1920x720 panel + source rect in the 1920x720 capture. */
function geometry(mode, target) {
    if (target === 'map') {
        var dh = Math.round(MAP_W * 720 / 1920); // 408
        return [{ dx: 0, dy: Math.round((MAP_H - dh) / 2), dw: MAP_W, dh: dh, sx: 0, sy: 0, sw: PANEL_W, sh: PANEL_H }];
    }
    if (mode === 'crop') {
        // Fill the panel; source is the whole capture (same 1920x720), but the
        // bottom strip is split around the gear window.
        return [
            { dx: 0, dy: 0, dw: PANEL_W, dh: GEAR.y0, sx: 0, sy: 0, sw: PANEL_W, sh: GEAR.y0 },
            { dx: 0, dy: GEAR.y0, dw: GEAR.x0, dh: PANEL_H - GEAR.y0, sx: 0, sy: GEAR.y0, sw: GEAR.x0, sh: PANEL_H - GEAR.y0 },
            { dx: GEAR.x1, dy: GEAR.y0, dw: PANEL_W - GEAR.x1, dh: PANEL_H - GEAR.y0, sx: GEAR.x1, sy: GEAR.y0, sw: PANEL_W - GEAR.x1, sh: PANEL_H - GEAR.y0 }
        ];
    }
    // contain (default): whole picture, letterboxed into the visible area
    // above the bottom strip; nothing cropped, gear window untouched.
    var dw = 1632, dh = Math.round(dw * 720 / 1920); // 612
    return [{ dx: Math.round((PANEL_W - dw) / 2), dy: 8, dw: dw, dh: dh, sx: 0, sy: 0, sw: PANEL_W, sh: PANEL_H }];
}

/* Per-layer video size: scale the ladder frame by the layer's share of the
 * panel width, even dimensions, min 64x32. */
function layerVideoSize(geo, ladderIdx, target) {
    if (target === 'map') { var ml = MAP_LADDER[ladderIdx]; return [ml[0], ml[1]]; }
    var base = LADDER[ladderIdx];
    var vw = Math.max(64, Math.round(base[0] * geo.dw / PANEL_W / 2) * 2);
    var vh = Math.max(32, Math.round(base[1] * geo.dh / PANEL_H / 2) * 2);
    return [vw, vh];
}

function clamp8(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

/* Capture (BGRA/RGBA raw) source rect -> YUV420 atlas (Y plane, then U|V
 * side by side in the lower half), full-range BT.601, nearest sampling. */
function toYUVAtlas(img, geo, vw, vh, atlas) {
    var need = vw * vh + vw * (vh >> 1);
    if (!atlas || atlas.length !== need) atlas = Buffer.alloc(need);
    var W = img.width, ch = 4, bgr = img.bgr, data = img.data;
    function rgb(sx, sy, px) {
        var i = (sy * W + sx) * ch;
        if (bgr) { px[0] = data[i + 2]; px[1] = data[i + 1]; px[2] = data[i]; }
        else { px[0] = data[i]; px[1] = data[i + 1]; px[2] = data[i + 2]; }
    }
    var px = [0, 0, 0];
    var y, x, sx, sy;
    for (y = 0; y < vh; y++) {
        sy = Math.min(img.height - 1, geo.sy + ((y + 0.5) * geo.sh / vh) | 0);
        var yi = y * vw;
        for (x = 0; x < vw; x++, yi++) {
            sx = Math.min(W - 1, geo.sx + ((x + 0.5) * geo.sw / vw) | 0);
            rgb(sx, sy, px);
            atlas[yi] = clamp8(0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2]);
        }
    }
    var base = vw * vh, half = vw >> 1;
    for (y = 0; y < (vh >> 1); y++) {
        sy = Math.min(img.height - 1, geo.sy + ((2 * y + 1) * geo.sh / vh) | 0);
        var row = base + y * vw;
        for (x = 0; x < half; x++) {
            sx = Math.min(W - 1, geo.sx + ((2 * x + 1) * geo.sw / vw) | 0);
            rgb(sx, sy, px);
            atlas[row + x] = clamp8(-0.168736 * px[0] - 0.331264 * px[1] + 0.5 * px[2] + 128);
            atlas[row + half + x] = clamp8(0.5 * px[0] - 0.418688 * px[1] - 0.081312 * px[2] + 128);
        }
    }
    return atlas;
}

/* ---- CarPlay gate (SOME/IP CarPlayManager.onScreenChange) ---- */
function startGate(log, onChange) {
    var state = { front: false, ok: false };
    var someip;
    try { someip = require('/usr/lib/someip.node'); } catch (e) {
        log('gate unavailable (no someip.node): ' + e.message + ' — mirror stays hidden');
        return state;
    }
    var CPM = {
        name: 'CarPlayManager', serviceId: 64353, version: { major: 0, minor: 5 },
        instances: { CarPlayManagerInst1: 128 }, methods: {},
        fields: {},
        events: { onScreenChange: { id: 32773, groups: [5], schema: { t: 'Enum', e: { PROJECTED: 0, NATIVE: 1 } } } },
        eventGroups: { fields: {}, events: { '32773': [5] } }
    };
    someip.buildProxy(CPM, 'CarPlayManagerInst1').then(function (p) {
        return p.init().then(function () {
            state.ok = true;
            log('gate ON: CarPlayManager.onScreenChange');
            p.subscribe({ name: 'onScreenChange', onReceive: function (v) {
                var o = (v && typeof v === 'object') ? v.screenOwner : v;
                var front = (o === 'PROJECTED' || o === 0);
                if (front !== state.front) { state.front = front; onChange(front); }
            }});
        });
    }).catch(function (e) { log('gate failed: ' + (e && e.message || e) + ' — mirror stays hidden'); });
    return state;
}

function loadClient(log) {
    var candidates = [
        path.join(__dirname, 'cluster_render_client.js'),
        '/var/opt/cluster-render/current/cluster_render_client.js'
    ];
    for (var i = 0; i < candidates.length; i++) {
        try {
            if (!fs.existsSync(candidates[i])) continue;
            var mod = require(candidates[i]);
            if (mod && typeof mod.ClusterRender === 'function') { log('client: ' + candidates[i]); return mod.ClusterRender; }
        } catch (e) { log('client load failed ' + candidates[i] + ': ' + e.message); }
    }
    throw new Error('cluster_render_client.js not found — install cluster-render from MGU Store');
}

function main() {
    var args = process.argv.slice(2);
    var mode = 'contain', target = 'map', enabled = true;
    for (var i = 0; i < args.length; i++) {
        if (args[i] === '--mode') mode = args[++i];
        else if (args[i] === '--target') target = args[++i] === 'panel' ? 'panel' : 'map';
        else if (args[i] === '--disabled') enabled = false;
    }
    function log(s) { console.log(new Date().toISOString() + ' ' + s); }
    if (fs.existsSync('/var/opt/waze-on-cluster/current')) {
        console.error('refused: waze-on-cluster installed (same cluster slot). Uninstall it first.');
        process.exit(1);
    }
    var ClusterRender = loadClient(log);
    var cr = new ClusterRender('carplay_mirror', '/dev/shm/cluster-render/render.sock');
    var ladderIdx = 0, layers = [], atlases = [], shown = null;
    var hosted = false;
    var gate = startGate(log, function (front) { log('screenOwner -> ' + (front ? 'PROJECTED (mirror)' : 'NATIVE (hide)')); writeStatus(); });
    function writeStatus() {
        try {
            fs.mkdirSync(path.dirname(STATUS_PATH));
        } catch (e) {}
        var showing = enabled && gate.front && target === 'map';
        try { fs.writeFileSync(STATUS_PATH, JSON.stringify(statusObject(showing, target, hosted && showing))); } catch (e) {}
    }
    setInterval(writeStatus, 1000);
    cr.on('host', function (t, ev) {
        if (t !== 'map') return;
        var now = !!(ev && ev.into);
        if (now !== hosted) { hosted = now; log('map ' + (hosted ? 'hosted into theme window' : 'back in its own slot')); writeStatus(); }
    });

    function buildLayers() {
        layers.forEach(function (l) { try { cr.drop(l.ref); } catch (e) {} });
        layers = []; atlases = [];
        var geos = geometry(mode, target);
        geos.forEach(function (geo) {
            var vs = layerVideoSize(geo, ladderIdx, target);
            var opts = { target: target, x: geo.dx, y: geo.dy, w: geo.dw, h: geo.dh, vw: vs[0], vh: vs[1], fps: ladderFor(target)[ladderIdx][2] };
            if (target === 'panel') opts.contend = true;   // map slot: no contend, theme hosts it
            var ref = cr.video(opts);
            layers.push({ ref: ref, geo: geo, vw: vs[0], vh: vs[1] });
            atlases.push(null);
        });
        shown = null;
        log('layers: target=' + target + ' mode=' + mode + ' ladder=' + ladderIdx + ' (' + ladderFor(target)[ladderIdx].join('x@') + 'fps, ~' +
            (bytesFor(target, ladderIdx) / 1048576).toFixed(2) + ' MB/s)');
        writeStatus();
    }
    buildLayers();
    cr.on('budget', function (capKb, maxKb, why) {
        log('budget ' + capKb + '/' + maxKb + ' KB/s' + (why ? ' ' + why : ''));
        // Step down until the ladder fits the reported cap with 15% headroom.
        var cap = capKb * 1024 * 0.85, next = ladderIdx;
        while (next < ladderFor(target).length - 1 && bytesFor(target, next) > cap) next++;
        if (next !== ladderIdx) { ladderIdx = next; buildLayers(); }
    });
    cr.on('ready', function () { shown = null; });
    cr.connect();

    /* control socket: {"cmd":"enable"|"disable"|"mode:contain"|"mode:crop"|"target:map"|"target:panel"|"status"} */
    try { fs.mkdirSync(path.dirname(CTL_SOCK)); } catch (e) {}
    try { fs.unlinkSync(CTL_SOCK); } catch (e) {}
    var net = require('net');
    net.createServer(function (sock) {
        sock.on('error', function () {});
        var buf = '';
        sock.on('data', function (d) {
            buf += d.toString('utf8');
            var lines = buf.split('\n'); buf = lines.pop();
            lines.forEach(function (line) {
                var m; try { m = JSON.parse(line); } catch (e) { return; }
                if (m.cmd === 'enable') { enabled = true; writeStatus(); }
                else if (m.cmd === 'disable') { enabled = false; writeStatus(); }
                else if (m.cmd === 'mode:contain' || m.cmd === 'mode:crop') { mode = m.cmd.slice(5); buildLayers(); }
                else if (m.cmd === 'target:map' || m.cmd === 'target:panel') { target = m.cmd.slice(7); ladderIdx = 0; buildLayers(); }
                sock.write(JSON.stringify({ enabled: enabled, mode: mode, target: target, front: gate.front, hosted: hosted, ladder: ladderIdx }) + '\n');
            });
        });
    }).listen(CTL_SOCK);

    var tmp = '/dev/shm/carplay_mirror_cap.rgb';
    var frames = 0, busy = false;
    function applyVisible(want) {
        if (shown === want) return;
        shown = want;
        layers.forEach(function (l) { cr.set(l.ref, { visible: want }); });
    }

    function tick() {
        var fps = ladderFor(target)[ladderIdx][2];
        var t0 = Date.now();
        function next() { setTimeout(tick, Math.max(0, Math.round(1000 / fps) - (Date.now() - t0))); }
        if (!enabled || !gate.front || busy) { applyVisible(false); setTimeout(tick, 300); return; }
        busy = true;
        var env = Object.assign({}, process.env, { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/wayland' });
        execFile('winston-grabber', ['-s', 'center', '-n', '1', tmp], { env: env, timeout: 6000 }, function (err) {
            busy = false;
            if (err) { log('capture failed: ' + (err.message || err)); applyVisible(false); setTimeout(tick, 500); return; }
            try {
                var img = { width: 1920, height: 720, bgr: true, data: fs.readFileSync(tmp) };
                if (img.data.length < 1920 * 720 * 4) throw new Error('short capture ' + img.data.length);
                applyVisible(true);
                layers.forEach(function (l, idx) {
                    atlases[idx] = toYUVAtlas(img, l.geo, l.vw, l.vh, atlases[idx]);
                    cr.frame(l.ref, atlases[idx], frames);
                });
                frames++;
                if (frames % (fps * 10) === 0) log('frame ' + frames + ' capture+convert ' + (Date.now() - t0) + ' ms');
            } catch (e) { log('frame failed: ' + e.message); }
            next();
        });
    }
    tick();
    function end() { try { applyVisible(false); } catch (e) {} cr.close(); setTimeout(function () { process.exit(0); }, 150); }
    process.on('SIGINT', end);
    process.on('SIGTERM', end);
}

if (require.main === module) main();
module.exports = { geometry: geometry, layerVideoSize: layerVideoSize, toYUVAtlas: toYUVAtlas, LADDER: LADDER, ladderBytes: ladderBytes, MAP_LADDER: MAP_LADDER, mapLadderBytes: mapLadderBytes, statusObject: statusObject, GEAR: GEAR, MAP_W: MAP_W, MAP_H: MAP_H };
