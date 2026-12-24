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
 * Brightness (0.4.3): cluster/HUD luma gain 50-150% (config brightness /
 * hudBrightness, default 100). HUD gain applies AFTER black crush with a
 * linear LUT (0->0, chroma 128->128) so HUD black stays pure black.
 * Map layer sits at the map target's own origin (0,0), full slot
 * 1088x480: cluster-render places the slot at MAP_SLOT (416,120) on the
 * panel itself. Sending x=416 inside the slot double-counted the offset
 * (0.4.3-0.4.9): in-car the picture shifted right with a ~416-src_x px
 * black block on the left of every theme hole. Theme host src rects are
 * slot pixels; with no theme the stock central Map view shows the slot.
 * HUD (0.3.0; whole interface since 0.4.11, user request): target
 * 'hud' (800x480 slot 0x323) gets the WHOLE CarPlay interface (dock
 * cropped per sidebar setting) contain-fit into the visible window —
 * no half-map crop, no bottom-left mask. Turn/map crops are still
 * sampled for nav detection only (hud auto = nav only; default since 0.4.17 is hud on = always while CarPlay is foreground, music/home included; native BMW still hides).
 * HUD clarity (0.4.12): atlas is window-native 560x280 (was 448x224
 * upscaled 1.25x), default size 120% (nearly fills window height,
 * sides clip), size up to 160% zoom; footprint-spread box sampling +
 * HUD unsharp 0.65. YUV420 chroma stays half-res (cluster-render fixed).
 * Sidebar (0.3.1): the CarPlay dock/status sidebar is cropped off the left
 * of the capture before scaling (default 140 px, sidebar:width:N to tune,
 * sidebar:on keeps it). The base project's Dashboard crop starts at x=140
 * on the same 1920x720 capture, i.e. content begins right of the dock.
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
var MAP_X = 0, MAP_Y = 0;                            // producer origin inside map target; slot sits at panel (416,120) via cluster-render
var STATUS_PATH = '/run/waze-on-cluster/status.json'; // theme waze.js reads this
/* Persisted config (0.4.0): the settings app pushes its whole config over the
 * control socket; we save it here (root-writable, survives reboot) and load
 * it at startup, so the tool alone restores the last settings. The app's own
 * copy lives in its data/settings.json (kit-persisted). */
var CONFIG_PATH = process.env.CARPLAY_MIRROR_CONFIG || '/var/lib/carplay-mirror/config.json';
function mkdirp(dir) {
    var parts = dir.split('/'), cur = '';
    for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) { cur = '/'; continue; }
        cur = cur === '/' ? '/' + parts[i] : cur + '/' + parts[i];
        try { fs.mkdirSync(cur); } catch (e) {}
    }
}
function configDefaults() {
    return { enabled: true, target: 'map', mode: 'crop', sidebar: 'crop', sidebarWidth: 140,
        hud: 'on', hudSize: 160, hudX: 0, hudY: -10, brightness: 100, hudBrightness: 100,
        clusterSource: 'mirror', hudSource: 'mirror' };
}
/* 0.4.18 background map arbitration. The CarPlay second-screen map stream
 * is produced by Maps on Cluster (waze-on-cluster tool): it patches the
 * carplay program so the phone sends the cluster map stream, decodes it
 * and draws the SAME cluster-render 'map' target (and optionally 'hud'),
 * writing the same status file. We cannot produce that stream ourselves
 * (capture only sees the foreground centre screen), so coexistence is
 * arbitration: per surface the user picks mirror or background map
 * (clusterSource/hudSource); a mirror surface also yields automatically
 * while CarPlay is in the background, so the background map shows then.
 * Yielding means dropping our producer layer entirely (a hidden hosted
 * layer could still win the host slot) and, for the cluster, not writing
 * the shared status file while yielded. */
function desiredSources(cfg, front) {
    cfg = cleanConfig(cfg);
    return {
        cluster: !!(cfg.enabled && front && cfg.clusterSource !== 'bgmap'),
        hud: !!(cfg.enabled && front && cfg.hud !== 'off' && cfg.hudSource !== 'bgmap')
    };
}
function bgMapPresent() {
    try { return fs.existsSync('/var/opt/waze-on-cluster/current'); } catch (e) { return false; }
}
function cleanConfig(c) {
    var d = configDefaults(), o = {};
    c = c || {};
    o.enabled = c.enabled !== false;
    o.target = c.target === 'panel' ? 'panel' : 'map';
    o.mode = c.mode === 'contain' ? 'contain' : 'crop';
    o.sidebar = c.sidebar === 'keep' ? 'keep' : 'crop';
    o.sidebarWidth = Math.max(0, Math.min(480, parseInt(c.sidebarWidth, 10) || d.sidebarWidth));
    o.hud = ['auto', 'on', 'off'].indexOf(c.hud) >= 0 ? c.hud : 'on'; // 0.4.17 default always-on (music/home too)
    o.hudSize = Math.max(30, Math.min(240, parseInt(c.hudSize, 10) || d.hudSize));
    o.hudX = Math.max(-200, Math.min(200, parseInt(c.hudX, 10) || 0));
    o.hudY = Math.max(-150, Math.min(150, parseInt(c.hudY, 10) || (c.hudY === 0 || c.hudY === '0' ? 0 : d.hudY)));
    o.brightness = Math.max(50, Math.min(150, parseInt(c.brightness, 10) || 100));
    o.hudBrightness = Math.max(50, Math.min(150, parseInt(c.hudBrightness, 10) || 100));
    o.clusterSource = c.clusterSource === 'bgmap' ? 'bgmap' : 'mirror';
    o.hudSource = c.hudSource === 'bgmap' ? 'bgmap' : 'mirror';
    return o;
}
function loadConfig() {
    try { return cleanConfig(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))); }
    catch (e) { return configDefaults(); }
}
function saveConfig(c) {
    try {
        mkdirp(path.dirname(CONFIG_PATH));
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(cleanConfig(c), null, 1));
    } catch (e) { /* read-only fs: settings still apply until restart */ }
}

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
/* Map-target ladders. Scaling chain: capture 1920x720 -> slot -> theme hole
 * (hosted 1:1 from slot pixels, e.g. Sport Nav hole 1188x448 shows the slot
 * scaled x1.09, Sport hole 860x450 crops the slot sides; no second big
 * scale). The big loss is capture->slot, so spend pixels there:
 *  - mode 'crop' (default, fill): centre-crop capture to the slot aspect
 *    (1632x720, sides -15%) and fill 1088x480: scale 0.667 vs contain 0.567,
 *    +18% linear resolution, no letterbox bars.
 *  - mode 'contain': whole screen into 1088x408 centred, nothing cropped.
 * Fill top rung 1088x480@6fps = 4.49 MB/s, under the ~5.5 ceiling with
 * headroom; contain top rung 1088x408@5fps = 3.18 MB/s. */
/* 0.4.7: map atlas is ALWAYS the full slot 1088x480, every rung.
 * Theme host src rects are slot pixels (slot 1088x480 at panel 416,120);
 * a smaller/offset layer (old contain 1088x408 at y+36, lower rungs
 * 960x424...) made the host crop misalign: picture shifted right,
 * black on the left in-car. Degrade by fps only, never by pixels.
 * Contain letterbox is painted inside the full-slot atlas. */
var MAP_LADDER = [
    [1088, 480, 5],    // contain: 3.74 MB/s
    [1088, 480, 4],
    [1088, 480, 3],
    [1088, 480, 2],
    [1088, 480, 1]
];
var MAP_FILL_LADDER = [
    [1088, 480, 6],    // 0.75 MB/frame -> 4.49 MB/s
    [1088, 480, 5],    // 3.74 MB/s
    [1088, 480, 4],
    [1088, 480, 3],
    [1088, 480, 2],
    [1088, 480, 1]
];
function mapLadderBytes(i, mode) { var l = (mode === 'crop' ? MAP_FILL_LADDER : MAP_LADDER)[i]; return l[0] * l[1] * 1.5 * l[2]; }
function ladderFor(target, mode) { return target === 'map' ? (mode === 'crop' ? MAP_FILL_LADDER : MAP_LADDER) : LADDER; }
function bytesFor(target, i, mode) { return target === 'map' ? mapLadderBytes(i, mode) : ladderBytes(i); }

/* waze-on-cluster-compatible status (theme shared/waze.js): rewritten ~1/s,
 * stale >10 s means not running. hosted:1 only while cluster-render hosts
 * our map layer into the theme window; the theme opens its hole on
 * state 'showing' + hosted. */
function statusObject(showing, target, hosted) {
    var o = { state: showing ? 'showing' : 'idle', target: target };
    if (hosted) o.hosted = 1;
    return o;
}

/* CarPlay sidebar (dock/status bar) crop. Default: crop 140 px off the
 * left (base project Dashboard crop starts x=140 on 1920x720 capture).
 * sidebar:off = crop it (default), sidebar:on = keep, sidebar:width:N. */
var SIDEBAR_DEFAULT_W = 140;
function sidebarDefaults() { return { crop: true, width: SIDEBAR_DEFAULT_W }; }
function contentRect(sidebar) {
    var sb = sidebar || sidebarDefaults();
    var x = sb.crop ? Math.max(0, Math.min(480, sb.width | 0)) : 0;
    return { sx: x, sy: 0, sw: PANEL_W - x, sh: PANEL_H };
}

/* Display geometry per fit mode. Returns list of {dx,dy,dw,dh, sx,sy,sw,sh}
 * display rect + source rect in the 1920x720 capture. Source is first
 * cropped to the content rect (sidebar removed), then fit:
 *  map crop (fill): centre-crop content to slot aspect. With sidebar off
 *    content is 1780x720, source 1632x720 at sx=214 (content sides -74 px
 *    each), scale 0.667 unchanged, sidebar and 74 px right edge gone.
 *  map contain: content 1780x720 -> 1088x440, scale 0.611 (was 0.567,
 *    +7.8% linear) because the dock no longer eats slot width.
 *  panel contain: content fit above bottom strip, 1582x640.
 *  panel crop: content centre-cropped vertically to panel aspect
 *    (1780x668), bottom strip split around the gear window. */
function geometry(mode, target, sidebar) {
    var c = contentRect(sidebar);
    if (target === 'map') {
        if (mode === 'crop') {
            var sw = Math.min(c.sw, Math.round(c.sh * MAP_W / MAP_H));
            var sh = Math.round(sw * MAP_H / MAP_W);
            return [{ dx: 0, dy: 0, dw: MAP_W, dh: MAP_H,
                sx: c.sx + Math.round((c.sw - sw) / 2), sy: Math.round((c.sh - sh) / 2), sw: sw, sh: sh }];
        }
        var scale = Math.min(MAP_W / c.sw, MAP_H / c.sh);
        var dw = Math.round(c.sw * scale), dh = Math.round(c.sh * scale);
        return [{ dx: Math.round((MAP_W - dw) / 2), dy: Math.round((MAP_H - dh) / 2), dw: dw, dh: dh, sx: c.sx, sy: 0, sw: c.sw, sh: c.sh }];
    }
    if (mode === 'crop') {
        var psh = Math.min(c.sh, Math.round(c.sw * PANEL_H / PANEL_W));
        var psy = Math.round((c.sh - psh) / 2);
        function seg(dx, dy, dw2, dh2) {
            return { dx: dx, dy: dy, dw: dw2, dh: dh2,
                sx: c.sx + Math.round(dx * c.sw / PANEL_W), sy: psy + Math.round(dy * psh / PANEL_H),
                sw: Math.round(dw2 * c.sw / PANEL_W), sh: Math.round(dh2 * psh / PANEL_H) };
        }
        return [
            seg(0, 0, PANEL_W, GEAR.y0),
            seg(0, GEAR.y0, GEAR.x0, PANEL_H - GEAR.y0),
            seg(GEAR.x1, GEAR.y0, PANEL_W - GEAR.x1, PANEL_H - GEAR.y0)
        ];
    }
    var pscale = Math.min(PANEL_W / c.sw, (GEAR.y0 - 8) / c.sh);
    var pdw = Math.round(c.sw * pscale), pdh = Math.round(c.sh * pscale);
    return [{ dx: Math.round((PANEL_W - pdw) / 2), dy: Math.round((GEAR.y0 - pdh) / 2), dw: pdw, dh: pdh, sx: c.sx, sy: 0, sw: c.sw, sh: c.sh }];
}

/* Per-layer video size: scale the ladder frame by the layer's share of the
 * panel width, even dimensions, min 64x32. */
function layerVideoSize(geo, ladderIdx, target, mode) {
    if (target === 'map') { var ml = ladderFor('map', mode)[ladderIdx]; return [ml[0], ml[1]]; }
    var base = LADDER[ladderIdx];
    var vw = Math.max(64, Math.round(base[0] * geo.dw / PANEL_W / 2) * 2);
    var vh = Math.max(32, Math.round(base[1] * geo.dh / PANEL_H / 2) * 2);
    return [vw, vh];
}

function clamp8(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

/* Brightness gain LUTs (0.4.3): linear luma gain, chroma scaled around 128.
 * Linear (not gamma) so 0 stays 0 and neutral chroma stays 128: HUD black
 * remains pure black after crush. Cached per percent; 100 = no-op. */
var _lutCache = {};
function brightnessLuts(pct) {
    pct = Math.max(50, Math.min(150, Math.round(pct) || 100));
    if (pct === 100) return null;
    if (_lutCache[pct]) return _lutCache[pct];
    var y = new Uint8Array(256), c = new Uint8Array(256), k = pct / 100;
    for (var i = 0; i < 256; i++) { y[i] = clamp8(i * k); c[i] = clamp8(128 + (i - 128) * k); }
    return (_lutCache[pct] = { y: y, c: c });
}
function applyBrightness(atlas, vw, vh, pct) {
    var lut = brightnessLuts(pct);
    if (!lut) return atlas;
    var i, n = vw * vh;
    for (i = 0; i < n; i++) atlas[i] = lut.y[atlas[i]];
    for (i = n; i < atlas.length; i++) atlas[i] = lut.c[atlas[i]];
    return atlas;
}

/* Capture (BGRA/RGBA raw) source rect -> YUV420 atlas (Y plane, then U|V
 * side by side in the lower half), full-range BT.601. Downscale sampling is
 * a 2x2 box average around each output pixel centre (the capture->slot step
 * is 0.57-0.67x, so nearest sampling aliases text badly; the box average is
 * the single biggest clarity win), then a mild unsharp on luma only
 * (amount 0.35) to restore edge contrast the box + 4:2:0 chroma soften.
 * The video atlas format is fixed 4:2:0 by cluster-render (no 4:4:4), so
 * coloured text edges stay chroma-limited; luma carries the readability. */
function toYUVAtlas(img, geo, vw, vh, atlas, brightnessPct, sharpenAmount) {
    var need = vw * vh + vw * (vh >> 1);
    if (!atlas || atlas.length !== need) atlas = Buffer.alloc(need);
    var W = img.width, H = img.height, ch = 4, bgr = img.bgr, data = img.data;
    var px = [0, 0, 0];
    function rgbAvg(cx, cy) {
        var x0 = Math.max(0, Math.min(W - 2, Math.round(cx - 0.5)));
        var y0 = Math.max(0, Math.min(H - 2, Math.round(cy - 0.5)));
        var i00 = (y0 * W + x0) * ch, i01 = i00 + ch, i10 = i00 + W * ch, i11 = i10 + ch;
        var c0 = bgr ? 2 : 0, c2 = bgr ? 0 : 2;
        px[0] = (data[i00 + c0] + data[i01 + c0] + data[i10 + c0] + data[i11 + c0]) * 0.25;
        px[1] = (data[i00 + 1] + data[i01 + 1] + data[i10 + 1] + data[i11 + 1]) * 0.25;
        px[2] = (data[i00 + c2] + data[i01 + c2] + data[i10 + c2] + data[i11 + c2]) * 0.25;
    }
    var y, x;
    var lut = brightnessLuts(brightnessPct);
    /* 0.4.12: spread the 2x2 box across the output pixel's source footprint
     * (HUD 1780->560 is 3.18x; adjacent-pixel sampling undersampled and
     * aliased). Samples sit at footprint edges (centre +/- footprint/2) on each axis: same
     * cost, much closer to a true area average. */
    var c0 = bgr ? 2 : 0, c2 = bgr ? 0 : 2;
    var colOff = new Int32Array(vw), colOff2 = new Int32Array(vw);
    var stepX = geo.sw / vw, stepY = geo.sh / vh;
    for (x = 0; x < vw; x++) {
        var cx = geo.sx + (x + 0.5) * stepX;
        colOff[x] = Math.max(0, Math.min(W - 1, Math.round(cx - stepX * 0.5 - 0.5))) * ch;
        colOff2[x] = Math.max(0, Math.min(W - 1, Math.round(cx + stepX * 0.5 - 0.5))) * ch;
    }
    for (y = 0; y < vh; y++) {
        var cy = geo.sy + (y + 0.5) * stepY;
        var y0 = Math.max(0, Math.min(H - 1, Math.round(cy - stepY * 0.5 - 0.5)));
        var y1 = Math.max(0, Math.min(H - 1, Math.round(cy + stepY * 0.5 - 0.5)));
        var rowOff = y0 * W * ch, rowOff2 = y1 * W * ch;
        var yi = y * vw;
        for (x = 0; x < vw; x++, yi++) {
            var i00 = rowOff + colOff[x], i01 = rowOff + colOff2[x], i10 = rowOff2 + colOff[x], i11 = rowOff2 + colOff2[x];
            var r = (data[i00 + c0] + data[i01 + c0] + data[i10 + c0] + data[i11 + c0]) * 0.25;
            var gg = (data[i00 + 1] + data[i01 + 1] + data[i10 + 1] + data[i11 + 1]) * 0.25;
            var b = (data[i00 + c2] + data[i01 + c2] + data[i10 + c2] + data[i11 + c2]) * 0.25;
            var yv = clamp8(0.299 * r + 0.587 * gg + 0.114 * b);
            atlas[yi] = lut ? lut.y[yv] : yv;
        }
    }
    sharpenY(atlas, vw, vh, sharpenAmount === undefined ? 0.35 : sharpenAmount);
    var base = vw * vh, half = vw >> 1;
    for (y = 0; y < (vh >> 1); y++) {
        var ccy = geo.sy + (2 * y + 1) * geo.sh / vh;
        var row = base + y * vw;
        for (x = 0; x < half; x++) {
            rgbAvg(geo.sx + (2 * x + 1) * geo.sw / vw, ccy);
            var uv = clamp8(-0.168736 * px[0] - 0.331264 * px[1] + 0.5 * px[2] + 128);
            var vv = clamp8(0.5 * px[0] - 0.418688 * px[1] - 0.081312 * px[2] + 128);
            atlas[row + x] = lut ? lut.c[uv] : uv;
            atlas[row + half + x] = lut ? lut.c[vv] : vv;
        }
    }
    return atlas;
}

/* Paint one geometry rect into a full-slot 1088x480 map atlas (black
 * elsewhere): contain letterbox lives inside the atlas so the producer
 * layer is always exactly MAP_SLOT and host src crops align 1:1. */
function blitAtlas(dst, vw, vh, sub, fw, fh, fx, fy) {
    for (var y = 0; y < fh; y++) sub.copy(dst, (fy + y) * vw + fx, y * fw, y * fw + fw);
    var sbase = fw * fh, dbase = vw * vh, sh2 = fw >> 1, dh2 = vw >> 1;
    for (var cy = 0; cy < (fh >> 1); cy++) {
        var uDst = dbase + ((fy >> 1) + cy) * vw + (fx >> 1);
        sub.copy(dst, uDst, sbase + cy * fw, sbase + cy * fw + sh2);
        sub.copy(dst, uDst + dh2, sbase + cy * fw + sh2, sbase + cy * fw + fw);
    }
}
function toMapAtlas(img, geo, atlas, scratch, brightnessPct) {
    var vw = MAP_W, vh = MAP_H, need = vw * vh + vw * (vh >> 1);
    if (!atlas || atlas.length !== need) atlas = Buffer.alloc(need);
    atlas.fill(0, 0, vw * vh); atlas.fill(128, vw * vh);
    var fw = Math.max(2, Math.round(geo.dw / 2) * 2), fh = Math.max(2, Math.round(geo.dh / 2) * 2);
    var fx = Math.max(0, Math.min(vw - fw, Math.round(geo.dx / 2) * 2));
    var fy = Math.max(0, Math.min(vh - fh, Math.round(geo.dy / 2) * 2));
    scratch = scratch || {};
    scratch.sub = toYUVAtlas(img, geo, fw, fh, scratch.sub, brightnessPct);
    blitAtlas(atlas, vw, vh, scratch.sub, fw, fh, fx, fy);
    return atlas;
}
/* Producer layer rect for map target: always the whole slot. */
function mapLayerRect() { return { x: MAP_X, y: MAP_Y, w: MAP_W, h: MAP_H, vw: MAP_W, vh: MAP_H }; }

/* In-place unsharp on the Y plane, rolling two source rows so no full-frame
 * copy is allocated. Edge pixels are left as-is. */
function sharpenY(atlas, vw, vh, amount) {
    if (vw < 3 || vh < 3 || !amount) return;
    var prev = Buffer.alloc(vw), cur = Buffer.alloc(vw), tmp;
    atlas.copy(prev, 0, 0, vw);
    for (var y = 1; y < vh - 1; y++) {
        var row = y * vw;
        atlas.copy(cur, 0, row, row + vw);
        for (var x = 1; x < vw - 1; x++) {
            var c = cur[x];
            var blur = (prev[x] + atlas[row + vw + x] + cur[x - 1] + cur[x + 1]) * 0.25;
            atlas[row + x] = clamp8(c + amount * (c - blur));
        }
        tmp = prev; prev = cur; cur = tmp;
    }
}


/* ---- HUD map only (0.3.0; turn card dropped 0.4.8; full-width 0.4.9) ----
 * Interface facts (read-only reference, reimplemented here; no GPL code):
 * cluster-render target 'hud' is slot 0x323 on an 800x480 canvas; the part
 * seen through the windshield is about x120..680, y100..380, and BMW's own
 * speed / speed-limit / Sport rev band draws over the bottom-left
 * (x120..350, y235..380) — keep that corner black. Waze-on-cluster's HUD
 * map scales to ~57% of HUD width, rounds corners, crushes the night
 * background to black (HUD black shows as nothing), yields to BMW popups,
 * and auto-disables after cluster restarts; we mirror those behaviours.
 * Layout here: one video layer over the visible window; map crop only,
 * full window width (0.4.9 — right-half-only left the left half empty
 * in-car, factory turn card did not appear there either), aspect-true
 * via a vertically trimmed src crop; only BMW's bottom-left speed/
 * limit corner is masked black so it and the road show through.
 * Video 448x224@3fps = 0.43 MB/s; with map fill
 * 4.49 MB/s the total is ~4.92 MB/s, under the ~5.5 ceiling. Budget events
 * degrade the HUD ladder first, then the cluster ladder. */
var HUD_W = 800, HUD_H = 480;
var HUD_WIN = { x: 120, y: 100, w: 560, h: 280 };   // visible through windshield
var HUD_BMW = { x0: 120, y0: 235, x1: 350, y1: 380 }; // BMW speed/limit/rev: keep black
/* 0.4.14: degrade by fps ONLY, never by pixels (same rule as map since
 * 0.4.7). Old rungs dropped atlas 560->448->336 and budget recovery
 * never raised it back: clear at start, blurry for the rest of the
 * drive. Atlas stays window-native 560x280 on every rung. */
var HUD_LADDER = [
    [560, 280, 4],    // 0.90 MB/s declared; window-native atlas (0.4.12)
    [560, 280, 3],    // 0.67 MB/s
    [560, 280, 2],
    [560, 280, 1]
];
function hudBytes(i) { var l = HUD_LADDER[i]; return l[0] * l[1] * 1.5 * l[2]; }
/* Pick rungs for a byte cap from the TOP every time (0.4.14): HUD
 * clarity first — degrade the cluster/map fps before touching HUD
 * fps, and a later budget event with a bigger cap automatically
 * raises both back (old code only ever stepped down). */
function pickBudget(capBytes, target, mode, hudOn) {
    var li = 0, hi = 0;
    function total() { return bytesFor(target, li, mode) + (hudOn ? hudBytes(hi) : 0); }
    while (li < ladderFor(target, mode).length - 1 && total() > capBytes) li++;
    while (hudOn && hi < HUD_LADDER.length - 1 && total() > capBytes) hi++;
    return { ladder: li, hud: hi };
}
/* Default crops for Gaode CarPlay (turn card top-left, map body right of it).
 * Layouts differ per app/split-screen; both rects are runtime-configurable
 * via the control socket (hud:crop:turn:x,y,w,h / hud:crop:map:x,y,w,h). */
function hudDefaults() {
    return {
        on: true, auto: true, sizePct: 160, dx: 0, dy: -10,
        black: 48,            // luma at/below this crushes to pure black; 0 = off
        brightness: 100,      // HUD luma gain %; applied after crush, black stays 0
        sidebarCrop: true, sidebarWidth: 140,
        turn: { sx: 130, sy: 24, sw: 570, sh: 255 }, // crop clamps to 140..700: contiguous with map crop at x700, no missing road segment at the seam
        map: { sx: 700, sy: 0, sw: 1120, sh: 720 }
    };
}
/* Display rect inside the HUD window (window coords, before size/pos):
 * map only, full width (0.4.9). Default size 100% = whole visible
 * window 560x280 (atlas 448x224); smaller sizes centre in the window.
 * Aspect is kept by trimming the src crop vertically (hudMapSrcRect),
 * never by stretching. The rect itself may overlap HUD_BMW; that
 * corner is masked to black in toHUDAtlas so BMW speed/limit shows. */
function hudGeometry(cfg) {
    /* 0.4.14: size may exceed 100% (up to 240): the rect then overflows
     * the visible window and toHUDAtlas clips it (zoom, edges cropped —
     * user-selectable). 100% = contain full width; default 160% fills the
     * visible window height and crops the sides (user: bigger). Position centres horizontally, sits
     * upper (dy default -10) to stay clear of the BMW speed readout;
     * dx/dy still move it, overflow allowed on every side. */
    var k = Math.max(30, Math.min(240, cfg.sizePct)) / 100;
    var src = hudSrcRect(cfg);
    var scale = Math.min(HUD_WIN.w * k / src.sw, HUD_WIN.h * k / src.sh);
    var w = Math.round(src.sw * scale), h = Math.round(src.sh * scale);
    var x = HUD_WIN.x + Math.round((HUD_WIN.w - w) / 2) + cfg.dx;
    var y = HUD_WIN.y + Math.round((HUD_WIN.h - h) / 2) + cfg.dy;
    if (h <= HUD_WIN.h) y = Math.max(HUD_WIN.y, Math.min(HUD_WIN.y + HUD_WIN.h - h, y));
    return { map: { dx: x, dy: y, dw: w, dh: h } };
}
/* HUD source (0.4.11): whole CarPlay interface, dock cropped per sidebar
 * setting — same content rect as the cluster mirror. Contain-fit into
 * the HUD window by hudGeometry, nothing of the interface cut off. */
function hudSrcRect(cfg) {
    return contentRect({ crop: cfg.sidebarCrop, width: cfg.sidebarWidth });
}
/* Src crop for display: same centre/width as the map crop, height
 * trimmed so src aspect == dst aspect (560x280 -> 1120x560, centred
 * vertically on the map body). Detection still samples the full crop. */
function hudMapSrcRect(cfg, dst) {
    var r = hudCropRect(cfg, 'map');
    var sh = Math.min(r.sh, Math.round(r.sw * dst.dh / dst.dw));
    var sw = Math.min(r.sw, Math.round(sh * dst.dw / dst.dh));
    return { sx: r.sx + Math.round((r.sw - sw) / 2),
             sy: r.sy + Math.round((r.sh - sh) / 2), sw: sw, sh: sh };
}
/* Effective HUD crop rect: when the sidebar is cropped, HUD crops must not
 * include it — shift/clamp the left edge to the content start (default turn
 * card 130..650 becomes 140..650). Map crop already right of the dock. */
function hudCropRect(cfg, part) {
    var r = cfg[part];
    if (!cfg.sidebarCrop) return { sx: r.sx, sy: r.sy, sw: r.sw, sh: r.sh };
    var x0 = Math.max(r.sx, Math.max(0, Math.min(480, cfg.sidebarWidth | 0)));
    return { sx: x0, sy: r.sy, sw: Math.max(40, r.sx + r.sw - x0), sh: r.sh };
}
/* Non-navigation hide heuristic (0.4.5, multi-feature): dark ratio alone
 * false-triggered on the CarPlay home screen (dark wallpaper + icon grid),
 * projecting home icons cropped as if they were a turn card + map. A real
 * nav screen must satisfy ALL of: (1) turn crop is a mostly-dark, colour-
 * uniform card block (modal quantised colour dominates) with some bright
 * arrow/distance text but not a bright screen; (2) saturation is low in
 * both crops (icons/album art are saturated, cards/maps are not, route
 * line aside); (3) no icon-grid signature (saturated-bright samples spread
 * over >=2 horizontal bands). Dark wallpaper alone fails (1) for lack of
 * bright card text; music fails (1)/(2); home grid fails (2)/(3).
 * hud:on forces show, hud:auto uses this, hud:off hides. */
function navFeatures(img, cfg) {
    var data = img.data, W = img.width, H = img.height;
    function sample(rect, cols, rows) {
        var f = { n: 0, dark: 0, bright: 0, sat: 0, red: 0, modal: 0, colours: {} };
        for (var gy = 0; gy < rows; gy++) for (var gx = 0; gx < cols; gx++) {
            var x = Math.min(W - 1, Math.max(0, rect.sx + Math.floor((gx + 0.5) * rect.sw / cols)));
            var y = Math.min(H - 1, Math.max(0, rect.sy + Math.floor((gy + 0.5) * rect.sh / rows)));
            var i = (y * W + x) * 4, b = data[i], g = data[i + 1], r = data[i + 2];
            var lum = 0.299 * r + 0.587 * g + 0.114 * b;
            var sat = Math.max(r, g, b) - Math.min(r, g, b);
            if (lum < 80) f.dark++;
            if (lum > 170) f.bright++;
            if (sat > 90 && lum > 50) f.sat++;
            if (r > 120 && r - g > 70 && r - b > 50) f.red++; // saturated red field (music album page)
            var key = (r >> 5) + ',' + (g >> 5) + ',' + (b >> 5);
            f.colours[key] = (f.colours[key] || 0) + 1;
            if (f.colours[key] > f.modal) f.modal = f.colours[key];
            f.n++;
        }
        f.dark /= f.n; f.bright /= f.n; f.sat /= f.n; f.red /= f.n; f.modal /= f.n;
        delete f.colours;
        return f;
    }
    var turn = sample(hudCropRect(cfg, 'turn'), 32, 20);
    var map = sample(hudCropRect(cfg, 'map'), 32, 20);
    // icon-grid signature over the whole content area: saturated-bright
    // samples in several horizontal bands (home screen icon rows)
    var x0 = cfg.sidebarCrop ? Math.max(0, Math.min(480, cfg.sidebarWidth | 0)) : 0;
    var bands = [0, 0, 0, 0, 0, 0], bandN = [0, 0, 0, 0, 0, 0];
    for (var gy = 0; gy < 24; gy++) for (var gx = 0; gx < 48; gx++) {
        var x = Math.min(W - 1, x0 + Math.floor((gx + 0.5) * (W - x0) / 48));
        var y = Math.min(H - 1, Math.floor((gy + 0.5) * H / 24));
        var i = (y * W + x) * 4, b = data[i], g = data[i + 1], r = data[i + 2];
        var lum = 0.299 * r + 0.587 * g + 0.114 * b;
        var band = Math.min(5, Math.floor(gy / 4));
        bandN[band]++;
        if (Math.max(r, g, b) - Math.min(r, g, b) > 90 && lum > 60) bands[band]++;
    }
    var iconRows = 0;
    for (var bi = 0; bi < 6; bi++) if (bands[bi] / bandN[bi] > 0.03) iconRows++;
    return { turn: turn, map: map, iconRows: iconRows,
             satAll: (turn.sat + map.sat) / 2,
             redAll: Math.max(turn.red, map.red) };
}
/* HUD auto show/hide hysteresis: navLikely alone flickers at the boundary.
 * Require 3 consecutive agreeing captures to switch, and hold a shown HUD
 * at least 4 s. Pure state machine for tests. */
function navGate(state, likely, now, veto, strong) {
    state = state || { shown: false, streak: 0, since: 0, missSince: 0, vetoSince: 0, strongSince: 0 };
    if (!state.shown) {
        state.missSince = 0; state.vetoSince = 0; state.strongSince = 0;
        state.streak = (likely && !strong) ? state.streak + 1 : 0;
        if (state.streak >= 4) { state.shown = true; state.streak = 0; state.since = now; }
        return state;
    }
    if (likely && !veto && !strong) { state.streak = 0; state.missSince = 0; state.vetoSince = 0; state.strongSince = 0; return state; }
    /* 0.4.16: while driving the moving map (traffic colours, route line,
     * POI icons, turn-card updates) makes navLikely/veto flap for a frame
     * or two every few seconds; instant veto + 3-frame hide + 4-frame
     * re-show was a visible HUD blink on that cadence. Hide only on
     * SUSTAINED non-nav: veto held 2.5 s, or plain non-nav held 4 s,
     * and never inside the first 10 s shown.
     * 0.4.17: that made switching to the music page linger up to ~10 s
     * (user: music still on HUD). A STRONG music signature (large
     * saturated album field, no low-saturation map, no turn card — see
     * navVerdict) cannot be a moving-map flap: sustained 1 s hides at
     * once, bypassing the 10 s min-hold. Plain/veto hysteresis unchanged,
     * so driving blink does not come back. */
    if (!state.missSince) state.missSince = now;
    if (veto) { if (!state.vetoSince) state.vetoSince = now; } else state.vetoSince = 0;
    if (strong) { if (!state.strongSince) state.strongSince = now; } else state.strongSince = 0;
    var strongSustained = state.strongSince && now - state.strongSince >= 1000;
    var sustained = (state.vetoSince && now - state.vetoSince >= 2500) || (now - state.missSince >= 4000);
    if (strongSustained || (sustained && now - state.since >= 10000)) {
        state.shown = false; state.streak = 0; state.since = now; state.missSince = 0; state.vetoSince = 0; state.strongSince = 0;
    }
    return state;
}
/* 0.4.7 strict (宁缺毋滥): music page still projected in-car — large
 * saturated red field + white album block passed the old loose gates
 * (or lingered via min-hold). Now ALL strong Gaode features must hit:
 * dark uniform turn card with bright arrow/text, low saturation in
 * both crops, no icon grid, and a saturated-red field vetoes outright.
 * Uncertain = hidden. */
/* Single-pass verdict: likely / veto / strong from one feature sample
 * (0.4.17; previously navLikely+navVeto sampled the frame twice).
 * strong = unmistakable music/home page: a large saturated field
 * (album art / blurred album background / icon grid) AND no turn-card
 * structure AND no low-saturation map body. A driving nav frame cannot
 * look like this for a sustained second — traffic colours and POI icons
 * keep satAll far below these bars and the card stays put. */
function navVerdict(img, cfg) {
    var f = navFeatures(img, cfg), t = f.turn;
    var veto = f.redAll > 0.05 || f.satAll > 0.18; // music/album veto
    var card = t.dark >= 0.55 && t.modal >= 0.35 &&
               t.bright >= 0.02 && t.bright <= 0.30 && t.sat <= 0.08;
    var mapOk = f.map.sat <= 0.10 && f.map.modal >= 0.18;
    var iconGrid = f.iconRows >= 2 && f.satAll >= 0.05;
    var bigSaturated = f.satAll >= 0.28 || f.redAll >= 0.15 ||
                       (f.iconRows >= 3 && f.satAll >= 0.15);
    var strong = bigSaturated && !card && f.map.sat > 0.05;
    return { likely: !veto && card && mapOk && !iconGrid, veto: veto, strong: strong };
}
function navVeto(img, cfg) { return navVerdict(img, cfg).veto; }
function navStrong(img, cfg) { return navVerdict(img, cfg).strong; }
function navLikely(img, cfg) { return navVerdict(img, cfg).likely; }
/* Crush dark luma to pure black in a YUV420 atlas (HUD black = transparent).
 * Chroma of crushed 2x2 blocks goes neutral so no colour halo remains. */
function crushBlack(atlas, vw, vh, threshold) {
    if (!threshold) return atlas;
    var i;
    for (i = 0; i < vw * vh; i++) if (atlas[i] <= threshold) atlas[i] = 0;
    var base = vw * vh, half = vw >> 1;
    for (var y = 0; y < (vh >> 1); y++) for (var x = 0; x < half; x++) {
        var y00 = (2 * y) * vw + 2 * x;
        if (atlas[y00] === 0 && atlas[y00 + 1] === 0 && atlas[y00 + vw] === 0 && atlas[y00 + vw + 1] === 0) {
            atlas[base + y * vw + x] = 128;
            atlas[base + y * vw + half + x] = 128;
        }
    }
    return atlas;
}
/* Composite the map crop into one HUD atlas: start from black, paint each
 * crop into its share of the frame (frame maps 1:1 onto the HUD window),
 * round the outer corners to black, then crush. Reuses toYUVAtlas per crop
 * into scratch atlases and blits luma/chroma blocks. */
function toHUDAtlas(img, cfg, vw, vh, atlas, scratch) {
    var need = vw * vh + vw * (vh >> 1);
    if (!atlas || atlas.length !== need) atlas = Buffer.alloc(need);
    atlas.fill(0, 0, vw * vh);
    atlas.fill(128, vw * vh);
    var geo = hudGeometry(cfg);
    var parts = [
        { src: hudSrcRect(cfg), dst: geo.map } // whole interface contain (0.4.11): no half crop, no mask
    ];
    scratch = scratch || {};
    parts.forEach(function (part, pi) {
        var fx = Math.round((part.dst.dx - HUD_WIN.x) * vw / HUD_WIN.w / 2) * 2;
        var fy = Math.round((part.dst.dy - HUD_WIN.y) * vh / HUD_WIN.h / 2) * 2;
        var fw = Math.max(2, Math.round(part.dst.dw * vw / HUD_WIN.w / 2) * 2);
        var fh = Math.max(2, Math.round(part.dst.dh * vh / HUD_WIN.h / 2) * 2);
        /* 0.4.12 zoom overflow: keep fx/fy possibly negative / beyond the
         * atlas; blit below clips to the intersection instead of shifting
         * the picture back inside (which would undo the zoom centring). */
        var key = 'p' + pi;
        scratch[key] = toYUVAtlas(img, { sx: part.src.sx, sy: part.src.sy, sw: part.src.sw, sh: part.src.sh }, fw, fh, scratch[key], null, 0.65); // HUD unsharp stronger: 3.18x downscale + 4:2:0
        var sub = scratch[key];
        var ix0 = Math.max(0, fx), iy0 = Math.max(0, fy);
        var ix1 = Math.min(vw, fx + fw), iy1 = Math.min(vh, fy + fh);
        if (ix1 > ix0 && iy1 > iy0) {
            for (var y = iy0; y < iy1; y++)
                sub.copy(atlas, y * vw + ix0, (y - fy) * fw + (ix0 - fx), (y - fy) * fw + (ix1 - fx));
            var sbase = fw * fh, dbase = vw * vh, sh2 = fw >> 1, dh2 = vw >> 1;
            for (var cy = iy0 >> 1; cy < (iy1 >> 1); cy++) {
                var scy = cy - (fy >> 1), sx0 = (ix0 - fx) >> 1, cw = (ix1 - ix0) >> 1;
                var uDst = dbase + cy * vw + (ix0 >> 1), vDst = uDst + dh2;
                sub.copy(atlas, uDst, sbase + scy * fw + sx0, sbase + scy * fw + sx0 + cw);
                sub.copy(atlas, vDst, sbase + scy * fw + sh2 + sx0, sbase + scy * fw + sh2 + sx0 + cw);
            }
        }
    });
    // rounded corners: blacken a small radius at the frame corners
    var R = Math.round(vw * 0.04);
    for (var yy = 0; yy < R; yy++) for (var xx = 0; xx < R; xx++) {
        if ((R - xx) * (R - xx) + (R - yy) * (R - yy) <= R * R) continue;
        atlas[yy * vw + xx] = 0; atlas[yy * vw + vw - 1 - xx] = 0;
        atlas[(vh - 1 - yy) * vw + xx] = 0; atlas[(vh - 1 - yy) * vw + vw - 1 - xx] = 0;
    }
    crushBlack(atlas, vw, vh, cfg.black);
    return applyBrightness(atlas, vw, vh, cfg.brightness); // after crush: 0->0, HUD black stays pure
}

/* Gate payload shapes seen/expected: 'PROJECTED'|'NATIVE', 0|1,
 * {screenOwner:...}, {value:...}, {owner:...}. null = unparsed (logged,
 * state unchanged) instead of silently reading as NATIVE. */
function gateFront(v) {
    var o = v;
    if (o && typeof o === 'object') o = o.screenOwner !== undefined ? o.screenOwner : (o.value !== undefined ? o.value : o.owner);
    if (o === 0 || o === '0' || o === 'PROJECTED') return true;
    if (o === 1 || o === '1' || o === 'NATIVE') return false;
    if (typeof o === 'string' && /PROJECTED/.test(o)) return true;
    if (typeof o === 'string' && /NATIVE/.test(o)) return false;
    return null;
}
/* Foreground fallback (0.4.4, tightened 0.4.6): if the SOME/IP gate sticks
 * at NATIVE (event missed/unparsed), the capture itself tells — but 0.4.4's
 * loose signature (dark dock + any saturated samples) also matched BMW
 * native pages, mirroring the whole head-unit UI, flickering at the
 * boundary. Now multi-feature, ALL required for 'carplay':
 *  (1) dock column x<140 mostly near-black;
 *  (2) saturated icon blobs confined to the icon column x25..115, spread
 *      over >=3 vertical bands (CarPlay dock icon stack; BMW left rail is
 *      monochrome/blue and does not stack saturated icons);
 *  (3) bright time/status samples in the dock top zone;
 *  (4) no BMW native signature: a light low-saturation header separator
 *      line spanning most of the width at y75..125 (native menu/settings
 *      header underline) vetoes outright.
 * Anything short of that is 'native' (veto/strong native) or 'unsure';
 * unsure never shows. Gate events outrank this entirely: the fallback only
 * arms after the gate has been silent a long time (see main), so a fresh
 * gate NATIVE can never be overridden by capture guessing. */
function dockFeatures(img) {
    var data = img.data, W = img.width;
    function px(x, y) {
        var i = (y * W + x) * 4, b = data[i], g = data[i + 1], r = data[i + 2];
        return { lum: 0.299 * r + 0.587 * g + 0.114 * b, sat: Math.max(r, g, b) - Math.min(r, g, b) };
    }
    var dark = 0, n = 0, iconSat = 0, dockSat = 0, topBright = 0, topN = 0;
    var bands = [0, 0, 0, 0, 0, 0], bandN = [0, 0, 0, 0, 0, 0];
    for (var y = 16; y < 712; y += 12) for (var x = 10; x < 138; x += 10) {
        var p = px(x, y);
        if (p.lum < 70) dark++;
        n++;
        if (p.sat > 90 && p.lum > 50) {
            dockSat++;
            if (x >= 25 && x <= 115) {
                iconSat++;
                if (y >= 100) { var bd = Math.min(5, Math.floor((y - 100) / 102)); bands[bd]++; }
            }
        }
        if (y < 92) { topN++; if (p.lum > 140) topBright++; }
    }
    for (var by = 100; by < 712; by += 12) bandN[Math.min(5, Math.floor((by - 100) / 102))] += 9; // x samples in icon column per row
    var iconBands = 0;
    for (var bi = 0; bi < 6; bi++) if (bandN[bi] && bands[bi] / bandN[bi] > 0.04) iconBands++;
    // BMW native header separator: light, low-sat row spanning x300..1800
    var headerLine = 0;
    for (var hy = 75; hy <= 125; hy += 5) {
        var hit = 0, hn = 0;
        for (var hx = 300; hx <= 1800; hx += 25) {
            var hp = px(hx, hy);
            if (hp.lum > 90 && hp.lum < 200 && hp.sat < 45) hit++;
            hn++;
        }
        if (hit / hn > headerLine) headerLine = hit / hn;
    }
    return { dark: dark / n, iconBands: iconBands,
             iconShare: dockSat ? iconSat / dockSat : 0,
             topBright: topN ? topBright / topN : 0,
             headerLine: headerLine };
}
function frontVerdict(img) {
    var f = dockFeatures(img);
    if (f.headerLine > 0.65) return 'native';            // BMW header underline: never CarPlay
    var carplay = f.dark > 0.62 && f.iconBands >= 3 &&
                  f.iconShare > 0.75 && f.topBright > 0.02 && f.topBright < 0.45;
    if (carplay) return 'carplay';
    if (f.iconBands <= 1 && f.dark > 0.4) return 'native'; // monochrome left rail
    return 'unsure';
}
function dockLikely(img) { return frontVerdict(img) === 'carplay'; }
/* Fallback show/hide hysteresis (0.4.6): slow in, fast out. Enter needs 4
 * consecutive 'carplay' probes; once shown, 3 consecutive non-carplay
 * frames hide (native verdicts count double), after a 1.5 s minimum hold
 * so a single boundary frame cannot flicker. Unsure never enters. */
function frontGate(state, verdict, now) {
    state = state || { shown: false, streak: 0, miss: 0, since: 0 };
    if (!state.shown) {
        state.streak = verdict === 'carplay' ? state.streak + 1 : 0;
        if (state.streak >= 4) { state.shown = true; state.streak = 0; state.miss = 0; state.since = now; }
        return state;
    }
    if (verdict === 'carplay') { state.miss = 0; return state; }
    state.miss += verdict === 'native' ? 2 : 1;
    if (state.miss >= 3 && now - state.since >= 1500) { state.shown = false; state.miss = 0; state.streak = 0; }
    return state;
}

/* ---- CarPlay gate (SOME/IP CarPlayManager.onScreenChange) ---- */
function startGate(log, onChange) {
    var state = { front: false, ok: false, events: 0, lastAt: 0, raw: null };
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
                state.events++; state.lastAt = Date.now();
                try { state.raw = JSON.stringify(v).slice(0, 80); } catch (e) { state.raw = String(v); }
                var front = gateFront(v);
                if (front === null) { log('gate event unparsed: ' + state.raw); return; }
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
    var cfg = loadConfig();
    var mode = cfg.mode, target = cfg.target, enabled = cfg.enabled;
    var sidebar = { crop: cfg.sidebar !== 'keep', width: cfg.sidebarWidth };
    for (var i = 0; i < args.length; i++) {
        if (args[i] === '--mode') mode = args[++i];
        else if (args[i] === '--target') target = args[++i] === 'panel' ? 'panel' : 'map';
        else if (args[i] === '--disabled') enabled = false;
    }
    var toolError = null;
    function log(s) {
        var line = new Date().toISOString() + ' ' + s;
        console.log(line);
        try { mkdirp('/dev/shm/carplay-mirror'); fs.appendFileSync('/dev/shm/carplay-mirror/mirror.log', line + '\n'); } catch (e) {}
    }
    if (fs.existsSync('/var/opt/carplay-map/current')) {
        // carplay-map is another capture producer on the same slot: still a
        // hard conflict. waze-on-cluster (Maps on Cluster, background map
        // stream) coexists since 0.4.18 via source arbitration.
        toolError = 'conflict: carplay-map installed (same cluster slot)';
        enabled = false;
        log('refused: ' + toolError + '. Uninstall it first, then restart.');
    }
    var cr = null;
    function connectRender() {
        if (cr || toolError) return !!cr;
        try {
            var ClusterRender = loadClient(log);
            cr = new ClusterRender('carplay_mirror', '/dev/shm/cluster-render/render.sock');
            cr.on('host', onHost); cr.on('budget', onBudget);
            cr.on('layer', function (ref, state, reason) { diag.layerStates[ref] = state + (reason ? ': ' + reason : ''); if (state === 'error' || state === 'waiting') log('layer ' + ref + ' ' + state + (reason ? ': ' + reason : '')); });
            cr.on('refused', function (op, ref, reason) {
                diag.refused = op + ': ' + reason; diag.refusedCount++;
                log('refused ' + op + ' ' + ref + ': ' + reason);
                // 'no such layer': our ref is dead (dropped by host/cluster restart).
                // Rebuild once with backoff so a fresh producer layer re-offers;
                // drop refusals during our own rebuild are expected, ignore those.
                if (/no such layer/.test(reason || '') && op !== 'drop') {
                    var now = Date.now();
                    if (now - lastRefusedRebuild > 15000) { lastRefusedRebuild = now; setTimeout(function () { log('refused rebuild: recreating layers'); try { buildLayers({ hud: true }); } catch (e) { log('refused rebuild failed: ' + e.message); } }, 2000); }
                }
            });
            cr.on('ready', function () { shown = null; log('cluster-render hello: backend=' + cr.backend + ' host_layers=' + (cr.hostLayers ? '1' : '0') + (cr.hostLayers ? '' : ' (OLD: theme cannot host map; update cluster-render)')); });
            cr.connect();
            log('cluster-render connected');
            return true;
        } catch (e) {
            toolError = 'cluster-render: ' + (e && e.message || e);
            log('cluster-render unavailable: ' + toolError + ' (retrying)');
            cr = null;
            return false;
        }
    }
    var ladderIdx = 0, layers = [], atlases = [], shown = null;
    var hudCfg = hudDefaults();
    hudCfg.on = cfg.hud !== 'off'; hudCfg.auto = cfg.hud === 'auto';
    hudCfg.sizePct = cfg.hudSize; hudCfg.dx = cfg.hudX; hudCfg.dy = cfg.hudY;
    hudCfg.sidebarCrop = sidebar.crop; hudCfg.sidebarWidth = sidebar.width; hudCfg.brightness = cfg.hudBrightness;
    var brightness = cfg.brightness, hudBrightness = cfg.hudBrightness;
    var diag = { mapFrames: 0, hudFrames: 0, layerStates: {}, refused: null, refusedCount: 0, hostEvent: null, rebuilds: 0, statusAt: 0, lastFrameAt: 0 };
    var hudIdx = 0, hudLayer = null, hudAtlas = null, hudScratch = {}, hudShown = null, hudErrors = 0, hudDisabled = false, hudTick = 0, hudNav = null;
    var hosted = false, hostedSince = 0, lastHostRetry = 0, lastRefusedRebuild = 0;
    var fallbackFront = false, frontState = null, toolStartAt = Date.now();
    function effFront() { return gate.front || fallbackFront; }
    function frontSource() { return gate.front ? 'gate' : (fallbackFront ? 'fallback' : 'none'); }
    /* Fallback arms only when the gate cannot be trusted to speak: gate
     * unavailable, or no gate event for 25 s (never, or long silent). A
     * fresh gate NATIVE always wins — capture guessing must never mirror
     * BMW native pages over an explicit gate verdict (0.4.5 bug). */
    function fallbackArmed() {
        if (gate.front) return false;
        if (!gate.ok) return Date.now() - toolStartAt > 10000;
        return Date.now() - Math.max(gate.lastAt, toolStartAt) > 25000;
    }
    var clusterSource = cfg.clusterSource, hudSource = cfg.hudSource;
    var mapActive = false, hudActive = false; // our producer layer should exist (mirror owns the surface)
    function reconcile(reason) {
        var d = desiredSources(currentConfig(), effFront());
        if (d.cluster === mapActive && d.hud === hudActive) { writeStatus(); return; }
        mapActive = d.cluster; hudActive = d.hud;
        log('source arbitration (' + reason + '): cluster=' + (mapActive ? 'mirror' : clusterSource === 'bgmap' ? 'bgmap' : 'bgmap(fallback)') +
            ' hud=' + (hudActive ? 'mirror' : hudSource === 'bgmap' ? 'bgmap' : 'bgmap(fallback)') +
            ' bgMapTool=' + (bgMapPresent() ? 'present' : 'absent'));
        if (!mapActive) hosted = false;
        try { buildLayers(); } catch (e) { log('reconcile build failed: ' + e.message); }
        writeStatus();
    }
    var gate = startGate(log, function (front) { log('screenOwner -> ' + (front ? 'PROJECTED (mirror)' : 'NATIVE (background map)')); if (!front) { hosted = false; } fallbackFront = false; frontState = null; reconcile('gate'); });
    function writeStatus() {
mkdirp(path.dirname(STATUS_PATH));
        if (bgMapPresent() && !mapActive) return; // yielded: status file belongs to waze-on-cluster, theme hole follows the background map
        var showing = mapActive && target === 'map'; // showing never waits for hosted: theme opens hole on showing+hosted, hosted lands via host event; gating showing on hosted would deadlock
        try { fs.writeFileSync(STATUS_PATH, JSON.stringify(statusObject(showing, target, hosted && showing))); diag.statusAt = Date.now(); } catch (e) {}
    }
    setInterval(writeStatus, 1000);
    /* Host fallback (0.4.3): showing into the map slot but no host landed for
     * 20 s (theme started after us / host refused / layer made before hello):
     * rebuild layers once per 30 s so a fresh producer layer re-offers itself.
     * Cooldown keeps this far from the old 3 s rebuild flicker. If the theme
     * app is not running at all, no host exists: the slot still shows in the
     * stock central Map view (slot placed by cluster-render). */
    setInterval(function () {
        if (!cr || !mapActive || target !== 'map' || hosted) return;
        var now = Date.now();
        if (now - lastHostRetry < 30000) return;
        if (!hostedSince) { hostedSince = now; return; }
        if (now - hostedSince < 20000) return;
        lastHostRetry = now; hostedSince = now;
        log('host retry: showing but not hosted for 20s, rebuilding map layer (HUD kept) (theme running? map-in-theme on? host_layers=' + (cr.hostLayers ? '1' : '0') + ')');
        try { buildLayers({ hud: true }); } catch (e) { log('host retry rebuild failed: ' + e.message); }
    }, 5000);
    function onHost(t, ev) {
        if (t !== 'map') return;
        diag.hostEvent = ev ? { into: ev.into || '', x: ev.x, y: ev.y, w: ev.w, h: ev.h, shown: ev.shown } : null;
        var now = !!(ev && ev.into && ev.shown !== 0); // hosted but shown nowhere (ID8 photo Dec 23): video under BMW pentagon, status must not claim hosted or theme cuts plate onto stock cluster; retry rebuild then re-offers
        if (now !== hosted) { hosted = now; hostedSince = now ? Date.now() : 0; log('map ' + (hosted ? 'hosted into theme window' : 'back in its own slot')); writeStatus(); }
    }

    function buildLayers(keep) {
        keep = keep || {};
        if (!cr) { layers = []; atlases = []; hudLayer = null; writeStatus(); return; }
        /* 0.4.16: partial rebuilds. A map-only rebuild (host retry, map
         * budget rung) must not drop/recreate the HUD layer, and vice
         * versa — dropping a live video layer is a visible blink, and
         * host-retry/budget events while driving made HUD flash. */
        var keepHud = !!(keep.hud && hudLayer), keepMap = !!(keep.map && layers.length);
        if (!keepMap) {
        layers.forEach(function (l) { if (!/error|dead|gone/.test(diag.layerStates[l.ref] || '')) { try { cr.drop(l.ref); } catch (e) {} } });
        layers = []; atlases = [];
        hosted = false; hostedSince = 0; // stale hosted from a dropped layer must not claim the new layer is in the theme window
        }
        var geos = (keepMap || !mapActive) ? [] : geometry(mode, target, sidebar); // yielded cluster: no producer layer at all, background map owns the slot
        geos.forEach(function (geo) {
            var vs = layerVideoSize(geo, ladderIdx, target, mode);
            // map: layer is ALWAYS the full slot at target origin (0,0,1088x480) so theme
            // host src rects (slot pixels) align; contain letterbox is inside atlas
            var mr = target === 'map' ? mapLayerRect() : null;
            var opts = mr ? { target: target, x: mr.x, y: mr.y, w: mr.w, h: mr.h, vw: mr.vw, vh: mr.vh, fps: ladderFor(target, mode)[ladderIdx][2] }
                          : { target: target, x: geo.dx, y: geo.dy, w: geo.dw, h: geo.dh, vw: vs[0], vh: vs[1], fps: ladderFor(target, mode)[ladderIdx][2] };
            if (target === 'panel') opts.contend = true;   // map slot: no contend, theme hosts it
            else { opts.hosted = true; opts.klass = 'content'; opts.z = 0; }  // producer layer a host of 'map' may place (theme window); content z0 like Waze's map layer (theme frame over it is z1+); z1 sat under BMW's pentagon in-car
            var ref = cr.video(opts);
            layers.push({ ref: ref, geo: geo, vw: vs[0], vh: vs[1] });
            atlases.push(null);
        });
        if (!keepMap) shown = null;
        if (hudLayer && !keepHud) { if (!/error|dead|gone/.test(diag.layerStates[hudLayer.ref] || '')) { try { cr.drop(hudLayer.ref); } catch (e) {} } hudLayer = null; }
        if (!keepHud && hudActive && hudCfg.on && !hudDisabled) { // yielded HUD: no layer, background map HUD (if enabled there) owns it
            var hl = HUD_LADDER[hudIdx];
            hudLayer = { ref: cr.video({ target: 'hud', x: HUD_WIN.x, y: HUD_WIN.y, w: HUD_WIN.w, h: HUD_WIN.h, vw: hl[0], vh: hl[1], fps: hl[2] }), vw: hl[0], vh: hl[1], fps: hl[2] };
            hudShown = null;
        }
        diag.rebuilds++;
        log('layers: target=' + target + ' mode=' + mode + ' sidebar=' + (sidebar.crop ? 'off/' + sidebar.width : 'on') + ' ladder=' + ladderIdx + ' (' + ladderFor(target, mode)[ladderIdx].join('x@') + 'fps, ~' +
            (bytesFor(target, ladderIdx, mode) / 1048576).toFixed(2) + ' MB/s)' + (hudLayer ? ' hud ' + hudLayer.vw + 'x' + hudLayer.vh + '@' + hudLayer.fps + 'fps ~' + (hudBytes(hudIdx) / 1048576).toFixed(2) + ' MB/s' : ' hud off'));
        writeStatus();
    }
    var probeSuppressUntil = 0, lastProbeAt = 0, lastBudgetRebuildAt = 0, pendingBudget = null, budgetTimer = null;
    function applyBudget(pick) {
        var mapChanged = pick.ladder !== ladderIdx, hudChanged = pick.hud !== hudIdx;
        if (!mapChanged && !hudChanged) return;
        ladderIdx = pick.ladder; hudIdx = pick.hud; lastBudgetRebuildAt = Date.now();
        buildLayers({ hud: !hudChanged, map: !mapChanged }); // untouched side keeps its live layer: no blink
    }
    function onBudget(capKb, maxKb, why) {
        // Recompute from the top (0.4.14): a recovered cap raises rungs
        // back automatically; HUD fps is degraded last (pickBudget).
        var pick = pickBudget(capKb * 1024 * 0.85, target, mode, !!hudLayer);
        if (pick.ladder === ladderIdx && pick.hud === hudIdx) { pendingBudget = null; return; }
        log('budget ' + capKb + '/' + maxKb + ' KB/s' + (why ? ' ' + why : '') + ' -> ladder ' + pick.ladder + ' hud ' + pick.hud);
        if (pick.ladder > ladderIdx || pick.hud > hudIdx) {
            if (Date.now() - lastProbeAt < 90000) probeSuppressUntil = Date.now() + 300000; // probe failed: back off
        }
        /* 0.4.16: cap can oscillate around a rung boundary while driving;
         * rebuilding on every event blinked HUD every few seconds.
         * Coalesce: at most one budget rebuild per 20 s, latest pick wins. */
        var wait = 20000 - (Date.now() - lastBudgetRebuildAt);
        if (wait <= 0) { applyBudget(pick); return; }
        pendingBudget = pick;
        if (!budgetTimer) budgetTimer = setTimeout(function () {
            budgetTimer = null;
            if (pendingBudget) { var p2 = pendingBudget; pendingBudget = null; applyBudget(p2); }
        }, wait);
    }
    /* If cluster-render never sends a recovery budget event, probe one
     * rung up every 45 s (HUD first) until back at the top; a budget
     * event that pushes us down again suppresses probing for 5 min. */
    setInterval(function () {
        if (!cr || Date.now() < probeSuppressUntil) return;
        if (hudIdx > 0) { hudIdx--; lastProbeAt = Date.now(); buildLayers({ map: true }); }
        else if (ladderIdx > 0) { ladderIdx--; lastProbeAt = Date.now(); buildLayers({ hud: true }); }
    }, 45000);
    connectRender();
    try { buildLayers(); } catch (e) { toolError = toolError || ('layers: ' + e.message); log('buildLayers failed: ' + e.message); }
    // Self-heal: retry cluster-render / layer build until it works (tool may
    // start before cluster-render, or the conflict may be removed + restart).
    setInterval(function () {
        if (!cr && !toolError) { if (connectRender()) { try { buildLayers(); } catch (e) { log('buildLayers retry failed: ' + e.message); } } }
        else if (toolError && toolError.indexOf('cluster-render:') === 0) { toolError = null; if (connectRender()) { try { buildLayers(); } catch (e) { log('buildLayers retry failed: ' + e.message); } } }
    }, 10000);

    function currentConfig() {
        return { enabled: enabled, target: target, mode: mode,
            sidebar: sidebar.crop ? 'crop' : 'keep', sidebarWidth: sidebar.width,
            hud: !hudCfg.on ? 'off' : (hudCfg.auto ? 'auto' : 'on'),
            hudSize: hudCfg.sizePct, hudX: hudCfg.dx, hudY: hudCfg.dy,
            brightness: brightness, hudBrightness: hudBrightness,
            clusterSource: clusterSource, hudSource: hudSource };
    }
    function applyConfig(c) {
        var next = cleanConfig(c);
        if (JSON.stringify(next) === JSON.stringify(cleanConfig(currentConfig()))) return; // app pushes every 3s: unchanged config must not rebuild layers (HUD flicker, hosting reset)
        var prev = cleanConfig(currentConfig());
        cfg = next;
        brightness = cfg.brightness; hudBrightness = cfg.hudBrightness; hudCfg.brightness = hudBrightness;
        var onlyBrightness = ['enabled','target','mode','sidebar','sidebarWidth','hud','hudSize','hudX','hudY','clusterSource','hudSource'].every(function (k) { return prev[k] === next[k]; });
        if (onlyBrightness) { saveConfig(cfg); return; } // gain applies next frame, no layer rebuild
        enabled = cfg.enabled; target = cfg.target; mode = cfg.mode; ladderIdx = 0;
        sidebar = { crop: cfg.sidebar !== 'keep', width: cfg.sidebarWidth };
        hudCfg.on = cfg.hud !== 'off'; hudCfg.auto = cfg.hud === 'auto';
        if (hudCfg.on) { hudDisabled = false; hudErrors = 0; }
        hudCfg.sizePct = cfg.hudSize; hudCfg.dx = cfg.hudX; hudCfg.dy = cfg.hudY;
        hudCfg.sidebarCrop = sidebar.crop; hudCfg.sidebarWidth = sidebar.width;
        clusterSource = cfg.clusterSource; hudSource = cfg.hudSource;
        saveConfig(cfg);
        var d = desiredSources(cfg, effFront()); mapActive = d.cluster; hudActive = d.hud;
        buildLayers();
    }
    /* control socket: {"cmd":"enable"|"disable"|"mode:contain"|"mode:crop"|"target:map"|"target:panel"|"status"} */
    mkdirp(path.dirname(CTL_SOCK));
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
                if (m.cmd === 'config') { applyConfig(m.config); }
                else if (m.cmd === 'enable') { enabled = true; writeStatus(); }
                else if (m.cmd === 'disable') { enabled = false; writeStatus(); }
                else if (m.cmd === 'mode:contain' || m.cmd === 'mode:crop') { mode = m.cmd.slice(5); ladderIdx = 0; buildLayers(); }
                else if (m.cmd === 'target:map' || m.cmd === 'target:panel') { target = m.cmd.slice(7); ladderIdx = 0; buildLayers(); }
                else if (m.cmd === 'cluster:mirror' || m.cmd === 'cluster:bgmap') { clusterSource = m.cmd.slice(8); reconcile('ctl'); }
                else if (m.cmd === 'hudsource:mirror' || m.cmd === 'hudsource:bgmap') { hudSource = m.cmd.slice(10); reconcile('ctl'); }
                else if (m.cmd.indexOf('brightness:') === 0) { brightness = Math.max(50, Math.min(150, parseInt(m.cmd.split(':')[1], 10) || 100)); }
                else if (m.cmd.indexOf('hudbrightness:') === 0) { hudBrightness = Math.max(50, Math.min(150, parseInt(m.cmd.split(':')[1], 10) || 100)); hudCfg.brightness = hudBrightness; }
                else if (m.cmd.indexOf('sidebar:') === 0) {
                    var sp = m.cmd.split(':');
                    if (sp[1] === 'off') sidebar.crop = true;
                    else if (sp[1] === 'on') sidebar.crop = false;
                    else if (sp[1] === 'width') sidebar.width = Math.max(0, Math.min(480, parseInt(sp[2], 10) || SIDEBAR_DEFAULT_W));
                    hudCfg.sidebarCrop = sidebar.crop; hudCfg.sidebarWidth = sidebar.width;
                    buildLayers();
                }
                else if (m.cmd.indexOf('hud:') === 0) {
                    var hp = m.cmd.split(':');
                    if (hp[1] === 'on') { hudCfg.on = true; hudCfg.auto = false; hudDisabled = false; hudErrors = 0; }
                    else if (hp[1] === 'off') hudCfg.on = false;
                    else if (hp[1] === 'auto') { hudCfg.on = true; hudCfg.auto = true; hudDisabled = false; hudErrors = 0; }
                    else if (hp[1] === 'size') hudCfg.sizePct = Math.max(30, Math.min(240, parseInt(hp[2], 10) || 160));
                    else if (hp[1] === 'pos') { var pp = (hp[2] || '0,0').split(','); hudCfg.dx = parseInt(pp[0], 10) || 0; hudCfg.dy = parseInt(pp[1], 10) || 0; }
                    else if (hp[1] === 'black') hudCfg.black = Math.max(0, Math.min(120, parseInt(hp[2], 10) || 0));
                    else if (hp[1] === 'crop' && (hp[2] === 'turn' || hp[2] === 'map')) {
                        var cp = (hp[3] || '').split(',').map(function (v) { return parseInt(v, 10) || 0; });
                        if (cp.length === 4 && cp[2] > 40 && cp[3] > 40) hudCfg[hp[2]] = { sx: cp[0], sy: cp[1], sw: cp[2], sh: cp[3] };
                    }
                    buildLayers();
                }
                if (m.cmd !== 'status' && m.cmd !== 'config') saveConfig(currentConfig());
                var statusSummary = null; try { statusSummary = JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8')); } catch (e) {}
                sock.write(JSON.stringify({ version: '0.4.18', diag: { mapFrames: diag.mapFrames, hudFrames: diag.hudFrames, rebuilds: diag.rebuilds, hostLayers: !!(cr && cr.hostLayers), backend: cr ? cr.backend : null, layerStates: diag.layerStates, refused: diag.refused, refusedCount: diag.refusedCount, hostEvent: diag.hostEvent, statusFile: statusSummary, statusAt: diag.statusAt, lastFrameAt: diag.lastFrameAt, gateEvents: gate.events, gateRaw: gate.raw, gateOk: gate.ok, fallbackFront: fallbackFront, frontSource: frontSource(), fallbackArmed: fallbackArmed(), want: !!(hosted || diag.hostEvent) }, error: toolError, enabled: enabled, mode: mode, target: target, sidebar: sidebar, front: effFront(), gateFront: gate.front, hosted: hosted, ladder: ladderIdx, config: currentConfig(), hud: { on: hudCfg.on, auto: hudCfg.auto, disabled: hudDisabled, sizePct: hudCfg.sizePct, dx: hudCfg.dx, dy: hudCfg.dy, black: hudCfg.black, ladder: hudIdx, vw: hudLayer ? hudLayer.vw : 0, vh: hudLayer ? hudLayer.vh : 0, fps: hudLayer ? hudLayer.fps : 0, brightness: hudBrightness }, brightness: brightness, clusterSource: clusterSource, hudSource: hudSource, mapActive: mapActive, hudActive: hudActive, bgMapPresent: bgMapPresent() }) + '\n');
            });
        });
    }).listen(CTL_SOCK, function () {
        // the settings app runs as the OAP user, the tool as root: open the socket to it
        try { fs.chmodSync(path.dirname(CTL_SOCK), 0o777); fs.chmodSync(CTL_SOCK, 0o666); } catch (e) {}
    });

    var tmp = '/dev/shm/carplay_mirror_cap.rgb';
    var frames = 0, busy = false, captureFails = 0;
    function applyVisible(want) {
        if (shown === want) return;
        shown = want;
        layers.forEach(function (l) { try { cr.set(l.ref, { visible: want }); } catch (e) {} });
    }

    function tick() {
        var fps = ladderFor(target, mode)[ladderIdx][2];
        var t0 = Date.now();
        function next() { setTimeout(tick, Math.max(0, Math.round(1000 / fps) - (Date.now() - t0))); }
        if (!cr || !enabled || busy) { applyVisible(false); if (hudLayer && hudShown) { hudShown = false; cr.set(hudLayer.ref, { visible: false }); } setTimeout(tick, 300); return; }
        if (!effFront()) {
            if (mapActive || hudActive) reconcile('background'); // drop mirror layers: background map takes cluster/HUD
            applyVisible(false); if (hudLayer && hudShown) { hudShown = false; cr.set(hudLayer.ref, { visible: false }); }
            // probe ~1/s, but only when fallback is armed (gate silent long):
            // a fresh gate NATIVE is trusted, native pages are never probed in
            if (!fallbackArmed()) { setTimeout(tick, 700); return; }
            busy = true;
            var penv = Object.assign({}, process.env, { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/wayland' });
            execFile('winston-grabber', ['-s', 'center', '-n', '1', tmp], { env: penv, timeout: 6000 }, function (perr) {
                busy = false;
                if (!perr) {
                    try {
                        var pimg = { width: 1920, height: 720, bgr: true, data: fs.readFileSync(tmp) };
                        if (pimg.data.length >= 1920 * 720 * 4) {
                            frontState = frontGate(frontState, frontVerdict(pimg), Date.now());
                            if (frontState.shown && !fallbackFront) { fallbackFront = true; log('gate fallback: strict CarPlay dock signature x4, mirroring (gate events=' + gate.events + ' raw=' + gate.raw + ')'); reconcile('fallback'); }
                        }
                    } catch (e) {}
                }
                setTimeout(tick, 700);
            });
            return;
        }
        if (!mapActive && !hudActive) { setTimeout(tick, 700); return; } // both surfaces on background map: nothing to capture
        busy = true;
        var env = Object.assign({}, process.env, { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/wayland' });
        execFile('winston-grabber', ['-s', 'center', '-n', '1', tmp], { env: env, timeout: 6000 }, function (err) {
            busy = false;
            if (err) { // 0.4.16: one dropped capture must not blank the cluster/HUD; hide only after 3 in a row
                if (++captureFails >= 3) { log('capture failed x' + captureFails + ': ' + (err.message || err)); applyVisible(false); if (hudLayer && hudShown) { hudShown = false; cr.set(hudLayer.ref, { visible: false }); } }
                setTimeout(tick, 500); return; }
            captureFails = 0;
            try {
                var img = { width: 1920, height: 720, bgr: true, data: fs.readFileSync(tmp) };
                if (img.data.length < 1920 * 720 * 4) throw new Error('short capture ' + img.data.length);
                if (fallbackFront && !gate.front) {
                    // verify every frame while fallback-shown: native/unsure
                    // hides fast (3 misses, native counts double) so a BMW
                    // page is never left mirrored; gate PROJECTED skips this
                    frontState = frontGate(frontState, frontVerdict(img), Date.now());
                    if (!frontState.shown) {
                        fallbackFront = false; hosted = false;
                        log('gate fallback: CarPlay signature lost, hiding');
                        reconcile('fallback-lost'); applyVisible(false);
                        if (hudLayer && hudShown) { hudShown = false; cr.set(hudLayer.ref, { visible: false }); }
                        setTimeout(tick, 300); return;
                    }
                }
                applyVisible(true);
                diag.lastFrameAt = Date.now();
                layers.forEach(function (l, idx) {
                    atlases[idx] = target === 'map'
                        ? toMapAtlas(img, l.geo, atlases[idx], l.scratch || (l.scratch = {}), brightness)
                        : toYUVAtlas(img, l.geo, l.vw, l.vh, atlases[idx], brightness);
                    cr.frame(l.ref, atlases[idx], frames); diag.mapFrames++;
                });
                frames++;
                if (hudLayer) {
                    hudNav = navGate(hudNav, hudCfg.auto ? navLikely(img, hudCfg) : true, Date.now(), hudCfg.auto && navVeto(img, hudCfg));
                    var hudWant = hudCfg.on && !hudDisabled && hudNav.shown;
                    if (hudShown !== hudWant) { hudShown = hudWant; cr.set(hudLayer.ref, { visible: hudWant }); }
                    var div = Math.max(1, Math.round(fps / hudLayer.fps));
                    if (hudWant && (++hudTick % div === 0)) {
                        try {
                            hudAtlas = toHUDAtlas(img, hudCfg, hudLayer.vw, hudLayer.vh, hudAtlas, hudScratch);
                            cr.frame(hudLayer.ref, hudAtlas, frames); diag.hudFrames++;
                            hudErrors = 0;
                        } catch (he) {
                            // HUD trouble must never take the cluster mirror down:
                            // three consecutive HUD errors disable HUD only.
                            if (++hudErrors >= 3) { hudDisabled = true; log('HUD auto-disabled after errors: ' + he.message + ' (hud:auto to retry)'); buildLayers(); }
                            else log('hud frame failed: ' + he.message);
                        }
                    }
                }
                if (frames % (fps * 10) === 0) log('frame ' + frames + ' capture+convert ' + (Date.now() - t0) + ' ms');
            } catch (e) { log('frame failed: ' + e.message); }
            next();
        });
    }
    tick();
    function end() { try { applyVisible(false); if (hudLayer) cr.set(hudLayer.ref, { visible: false }); } catch (e) {} try { if (cr) cr.close(); } catch (e) {} setTimeout(function () { process.exit(0); }, 150); }
    process.on('SIGINT', end);
    process.on('SIGTERM', end);
}

if (require.main === module) main();
module.exports = { desiredSources: desiredSources, bgMapPresent: bgMapPresent, gateFront: gateFront, dockLikely: dockLikely, dockFeatures: dockFeatures, frontVerdict: frontVerdict, frontGate: frontGate, configDefaults: configDefaults, cleanConfig: cleanConfig, loadConfig: loadConfig, saveConfig: saveConfig, CONFIG_PATH: CONFIG_PATH, sidebarDefaults: sidebarDefaults, contentRect: contentRect, hudCropRect: hudCropRect, SIDEBAR_DEFAULT_W: SIDEBAR_DEFAULT_W, hudDefaults: hudDefaults, hudGeometry: hudGeometry, hudMapSrcRect: hudMapSrcRect, hudSrcRect: hudSrcRect, navLikely: navLikely, navVeto: navVeto, navFeatures: navFeatures, toMapAtlas: toMapAtlas, mapLayerRect: mapLayerRect, navGate: navGate, crushBlack: crushBlack, toHUDAtlas: toHUDAtlas, HUD_LADDER: HUD_LADDER, hudBytes: hudBytes, pickBudget: pickBudget, HUD_WIN: HUD_WIN, HUD_BMW: HUD_BMW, geometry: geometry, layerVideoSize: layerVideoSize, toYUVAtlas: toYUVAtlas, LADDER: LADDER, ladderBytes: ladderBytes, MAP_LADDER: MAP_LADDER, MAP_FILL_LADDER: MAP_FILL_LADDER, sharpenY: sharpenY, mapLadderBytes: mapLadderBytes, statusObject: statusObject, GEAR: GEAR, MAP_W: MAP_W, MAP_H: MAP_H, MAP_X: MAP_X, MAP_Y: MAP_Y, brightnessLuts: brightnessLuts, applyBrightness: applyBrightness };
