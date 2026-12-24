'use strict';
/**
 * CarPlay 镜像设置应用：中控中文设置页 + 把设置推送给镜像工具。
 *
 * 持久化两层：设置由 kit 存在应用 data/settings.json（重启不丢）；每次启动
 * 与每次改动都把整份配置发给工具的控制 socket（/dev/shm/carplay-mirror/
 * ctl.sock），工具再存一份到 /var/lib/carplay-mirror/config.json，工具单独
 * 重启也能恢复。状态回读：轮询工具 status，页面顶部显示工具是否在运行、
 * CarPlay 是否在前台、当前实际生效的模式。Node 8 兼容写法。
 */
var net = require('net');
var fs = require('fs');
var mgu = require('./kit/mgu');

var CTL_SOCK = process.env.CARPLAY_MIRROR_CTL || '/dev/shm/carplay-mirror/ctl.sock';

function configOf(settings) {
    return {
        enabled: settings.get('enabled') !== false,
        target: settings.get('target') === 'panel' ? 'panel' : 'map',
        mode: settings.get('mode') === 'contain' ? 'contain' : 'crop',
        sidebar: settings.get('sidebar') === 'keep' ? 'keep' : 'crop',
        hud: ['auto', 'on', 'off'].indexOf(settings.get('hud')) >= 0 ? settings.get('hud') : 'on',
        hudSize: settings.get('hudSize') || 160,
        hudX: settings.get('hudX') || 0,
        hudY: settings.get('hudY') === undefined || settings.get('hudY') === null ? -10 : settings.get('hudY'),
        brightness: settings.get('brightness') || 100,
        hudBrightness: settings.get('hudBrightness') || 100,
        clusterSource: settings.get('clusterSource') === 'bgmap' ? 'bgmap' : 'mirror',
        hudSource: settings.get('hudSource') === 'bgmap' ? 'bgmap' : 'mirror'
    };
}

/* 发一条命令给工具，回调收到状态行（或 null=连不上）。 */
function sendCmd(cmd, cb) {
    var sock, done = false, buf = '';
    function finish(v) { if (!done) { done = true; try { sock.destroy(); } catch (e) {} cb(v); } }
    try { sock = net.connect(CTL_SOCK); } catch (e) { cb(null); return; }
    sock.setTimeout(1500, function () { finish(null); });
    sock.on('error', function () { finish(null); });
    sock.on('connect', function () { sock.write(JSON.stringify(cmd) + '\n'); });
    sock.on('data', function (d) {
        buf += d.toString('utf8');
        var i = buf.indexOf('\n');
        if (i < 0) return;
        try { finish(JSON.parse(buf.slice(0, i))); } catch (e) { finish(null); }
    });
}

/* kit 的 cjk 字库只有汉字、label 字库没有汉字：中英混排分段绘制 */
function isCjk(ch) { return /[\u3000-\u9fff\uff00-\uffef]/.test(ch); }
function segments(str) {
    var out = [], cur = '', cjk = null;
    String(str).split('').forEach(function (ch) {
        var c = isCjk(ch);
        if (cjk === null || c === cjk) { cur += ch; cjk = c; }
        else { out.push({ t: cur, cjk: cjk }); cur = ch; cjk = c; }
    });
    if (cur) out.push({ t: cur, cjk: cjk });
    return out;
}
function drawText(cv, str, x, y, size, color, opts) {
    opts = opts || {};
    var segs = segments(str), widths = segs.map(function (sg) {
        return cv.textWidth(sg.t, size, { font: sg.cjk ? undefined : (opts.font || 'label'), literal: true });
    });
    var total = widths.reduce(function (a, b) { return a + b; }, 0);
    var pen = opts.align === 'center' ? x - total / 2 : opts.align === 'right' ? x - total : x;
    segs.forEach(function (sg, i) {
        cv.text(sg.t, pen, y, size, color, { font: sg.cjk ? undefined : (opts.font || 'label'), literal: true });
        pen += widths[i];
    });
    return total;
}
function textW(cv, str, size, opts) {
    opts = opts || {};
    return segments(str).reduce(function (a, sg) {
        return a + cv.textWidth(sg.t, size, { font: sg.cjk ? undefined : (opts.font || 'label'), literal: true });
    }, 0);
}

var ROWS = [
    { key: 'enabled', label: '镜像开关', opts: [[true, '开'], [false, '关']] },
    { key: 'target', label: '显示位置', opts: [['map', '仪表地图窗'], ['panel', '整屏仪表']] },
    { key: 'mode', label: '画面模式', opts: [['crop', '填满'], ['contain', '等比']] },
    { key: 'sidebar', label: '状态栏', opts: [['crop', '裁掉'], ['keep', '保留']] },
    { key: 'hud', label: 'HUD 模式', opts: [['on', '常显'], ['auto', '自动'], ['off', '关闭']] },
    { key: 'hudSize', label: 'HUD 大小', step: 10, min: 30, max: 240, unit: '%' },
    { key: 'hudX', label: 'HUD 左右', step: 20, min: -100, max: 100, unit: 'px' },
    { key: 'hudY', label: 'HUD 上下', step: 20, min: -60, max: 60, unit: 'px' },
    { key: 'brightness', label: '仪表亮度', step: 10, min: 50, max: 150, unit: '%' },
    { key: 'hudBrightness', label: 'HUD 亮度', step: 10, min: 50, max: 150, unit: '%' },
    { key: 'clusterSource', label: '仪表显示', opts: [['mirror', '镜像'], ['bgmap', '导航地图']] },
    { key: 'hudSource', label: 'HUD 显示', opts: [['mirror', '镜像'], ['bgmap', '导航地图']] }
];

function startSync(ctx) {
    // 0.4.17 one-time migration: saved 'auto' (old default, pushed every 3s)
    // would override the new always-on default forever. Force hud='on' once;
    // afterwards the user's own choice (incl. back to auto) sticks.
    try {
        if (!ctx.settings.get('hudAlwaysMigrated')) {
            ctx.settings.set('hud', 'on');
            ctx.settings.set('hudAlwaysMigrated', true);
        }
    } catch (e) {}
    var state = { status: null, push: null };
    function push() {
        sendCmd({ cmd: 'config', config: configOf(ctx.settings) }, function (st) {
            state.status = st;
            if (state.onStatus) state.onStatus();
        });
    }
    state.push = push;
    ctx.settings.onChange(push);
    push();
    // 工具可能比应用晚起（或中途重启）：每 5 秒对一次状态，顺带补推配置
    setInterval(push, 3000);
    return state;
}

function Page(ctx, sync) {
    var W = 1600, H = 520;
    var C = { bg: '#05070a', text: '#eef2f8', dim: '#8a96a8', blue: '#2b7fff', line: '#ffffff14', card: '#ffffff0d', green: '#7fd3a0', amber: '#e0a340' };
    var dirty = true, drawnAt = 0, loop = null;
    function kick() { dirty = true; if (loop && loop.kick) loop.kick(); }
    sync.onStatus = kick;
    ctx.settings.onChange(kick);
    if (ctx.onLayout) ctx.onLayout(kick);

    function statusText() {
        var st = sync.status;
        if (!st) {
            var conflict = false, installed = false;
            try { conflict = fs.existsSync('/var/opt/carplay-map/current'); } catch (e) {} // waze-on-cluster coexists since 0.4.18 (background map arbitration)
            try { installed = fs.existsSync('/var/opt/carplay-mirror/current'); } catch (e) {}
            if (conflict) return { t: '与 Waze 同用一窗：请关掉 carplay-map', c: C.amber };
            if (!installed) return { t: '工具未安装：请安装 carplay-mirror 工具', c: C.amber };
            return { t: '工具未运行：请再启动', c: C.amber };
        }
        if (st.error) {
            if (String(st.error).indexOf('conflict') === 0) return { t: '与 Waze 同用一窗：请关掉 carplay-map', c: C.amber };
            if (String(st.error).indexOf('cluster-render') === 0) return { t: '工具运行中 · cluster-render 未装', c: C.amber };
            return { t: '工具运行中 · 等待显示，请再启动', c: C.amber };
        }
        if (!st.enabled) return { t: '工具运行中 · 镜像已关闭', c: C.dim };
        var where = st.target === 'panel' ? '整屏仪表' : '仪表地图窗';
        var hud = st.hud && st.hud.on ? (st.hud.auto ? 'HUD 自动' : 'HUD 常显') : 'HUD 关';
        var src = '仪表' + (st.mapActive ? '镜像' : '导航地图') + ' · HUD ' + (st.hudActive ? '镜像' : '导航地图');
        if (!st.bgMapPresent && (!st.mapActive || !st.hudActive))
            return { t: '工具运行中 · ' + src + ' · 未安装地图应用（Maps on Cluster）', c: C.amber };
        return { t: '工具运行中 · ' + where + ' · ' + hud + ' · ' + src + (st.front ? ' · CarPlay 在前台' : ' · 等待 CarPlay'), c: st.front ? C.green : C.dim };
    }

    function diagText() {
        var st = sync.status;
        if (!st) return '诊断：工具无响应';
        var d = st.diag || {};
        var sf = d.statusFile ? (d.statusFile.state + '/' + d.statusFile.target + (d.statusFile.hosted ? '/hosted' : '')) : '无';
        var t = '诊断：帧 ' + (d.mapFrames || 0) + ' · 前台 ' + (st.front ? '是' : '否') +
            ' · hosted ' + (st.hosted ? '是' : '否') + ' · host_layers ' + (d.hostLayers ? '是' : '否') +
            ' · status ' + sf;
        var he = d.hostEvent; t += ' · v' + (st.version || '?') + '/0.4.18 shown=' + (he ? he.shown : '无') + (he && he.into ? ' host=' + he.x + ',' + he.y + ' ' + he.w + 'x' + he.h : '');
        if (d.refused) t += ' · 拒绝 ' + d.refused;
        return t;
    }
    function diagText2() {
        var st = sync.status;
        if (!st || !st.diag) return '';
        var d = st.diag, now = Date.now();
        function ago(t) { return t ? Math.max(0, Math.round((now - t) / 1000)) + 's' : '无'; }
        var rung = '档 仪' + (st.ladder || 0) + '/HUD' + ((st.hud && st.hud.ladder) || 0) +
            (st.hud && st.hud.vw ? ' ' + st.hud.vw + 'x' + st.hud.vh + '@' + st.hud.fps : '') + ' · ';
        return rung + '状态 ' + ago(d.statusAt) + ' · 帧 ' + ago(d.lastFrameAt) + ' · 拒绝 ' + (d.refusedCount || 0) +
            ' · 主题 want ' + (d.want ? '是' : '否') + ' · 前台 ' + (st.gateFront ? 'gate' : (d.fallbackFront ? '补' : '否')) +
            ' · gate ' + (d.gateEvents || 0);
    }
    function diagHint() {
        var st = sync.status;
        if (!st || !st.diag) return '';
        if (st.diag.mapFrames > 0 && !st.hosted && st.front)
            return '帧在发但未进主题窗：确认主题在运行、地图显示已开、主题已更新';
        return '';
    }

    function render() {
        var cv = ctx.canvas(W, H);
        cv.clear(C.bg);
        drawText(cv, 'CarPlay 镜像', 48, 58, 34, C.text, { font: 'bold' });
        var st = statusText();
        drawText(cv, st.t, 48, 92, 19, st.c);
        drawText(cv, diagText(), 48, 114, 16, C.dim);
        drawText(cv, diagText2(), 48, 136, 16, C.dim);
        var hint = diagHint();
        if (hint) drawText(cv, hint, 900, 116, 16, C.amber);
        var y = 148, rh = 30; // 12 rows fit the 520 canvas
        ROWS.forEach(function (row, i) {
            var ry = y + i * rh;
            cv.roundRect(40, ry, W - 80, rh - 6, 10, C.card);
            drawText(cv, row.label, 68, ry + 24, 20, C.text);
            var val = ctx.settings.get(row.key);
            if (row.opts) {
                var x = 560;
                row.opts.forEach(function (o) {
                    var w = Math.max(150, textW(cv, o[1], 19) + 52);
                    var sel = val === o[0];
                    cv.roundRect(x, ry + 5, w, rh - 16, (rh - 16) / 2, sel ? C.blue : '#ffffff10');
                    drawText(cv, o[1], x + w / 2, ry + 23, 18, sel ? '#ffffff' : C.dim, { align: 'center', font: sel ? 'bold' : 'label' });
                    (function (v) {
                        cv.target(x, ry, w, rh, function () { ctx.settings.set(row.key, v); kick(); }, 'set:' + row.key + ':' + v, 10);
                    })(o[0]);
                    x += w + 16;
                });
            } else {
                var bx = 560, bw = 64;
                cv.roundRect(bx, ry + 5, bw, rh - 16, 8, '#ffffff10');
                drawText(cv, '-', bx + bw / 2, ry + 24, 22, C.text, { align: 'center' });
                cv.roundRect(bx + bw + 190, ry + 5, bw, rh - 16, 8, '#ffffff10');
                drawText(cv, '+', bx + bw + 190 + bw / 2, ry + 24, 22, C.text, { align: 'center' });
                drawText(cv, String(val) + ' ' + row.unit, bx + bw + 95, ry + 24, 20, C.text, { align: 'center', font: 'bold' });
                (function (r) {
                    cv.target(bx, ry, bw, rh, function () { ctx.settings.set(r.key, Math.max(r.min, (ctx.settings.get(r.key) || 0) - r.step)); kick(); }, 'dec:' + r.key, 10);
                    cv.target(bx + bw + 190, ry, bw, rh, function () { ctx.settings.set(r.key, Math.min(r.max, (ctx.settings.get(r.key) || 0) + r.step)); kick(); }, 'inc:' + r.key, 10);
                })(row);
            }
        });
        return ctx.ui.image('MAIN_GFX', cv);
    }

    loop = ctx.loop('MAIN', 5, function () {
        var now = Date.now();
        if (!dirty && now - drawnAt < 1000) return null;
        dirty = false; drawnAt = now;
        return render();
    });
    return { render: render, kick: kick };
}

mgu.run({
    background: function (bg) { return startSync(bg); },
    start: function (ctx) {
        var sync = ctx.background || startSync(ctx);
        Page(ctx, sync);
    }
});
