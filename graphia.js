if (typeof globalThis.ns_setupCallback !== 'function') {
globalThis.ns_setupCallback = () => {};
}

// Layer blend modes: [canvas composite operation, name]
const Graphia_BLEND_MODES = [
    ['source-over', 'Normal'],   ['multiply', 'Multiply'],     ['screen', 'Screen'],
    ['overlay', 'Overlay'],      ['soft-light', 'Soft light'], ['hard-light', 'Hard light'],
    ['darken', 'Darken'],        ['lighten', 'Lighten'],       ['color-dodge', 'Colour dodge'],
    ['color-burn', 'Colour burn'], ['difference', 'Difference'], ['exclusion', 'Exclusion'],
    ['hue', 'Hue'],              ['saturation', 'Saturation'], ['color', 'Colour'],
    ['luminosity', 'Luminosity'],
];

// Glitch filters, ported from the glitchvj frei0r plugins (glitch.c).
// Pixels are handled as one 32-bit number each (little-endian RGBA: R in the low byte),
// exactly like the C version. Every effect reads `s` and writes all of `d`.
// c = { W, H, amount, x1, x2, r }: strength and two extra settings (0..1), r = random source.
const Glitch = (() => {
    const R = p => p & 255, G = p => (p >>> 8) & 255, B = p => (p >>> 16) & 255, A = p => p & 0xFF000000;
    const c8 = v => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
    const ci = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const pack = (r, g, b, a) => c8(r) | (c8(g) << 8) | (c8(b) << 16) | a;

    // small seeded random generator (mulberry32); r() in [0,1), r.int(lo, hi) in [lo, hi)
    function rng(seed) {
        let t0 = seed >>> 0;
        const r = () => {
            t0 = (t0 + 0x6D2B79F5) >>> 0;
            let t = t0;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        r.int = (lo, hi) => (hi <= lo ? lo : lo + Math.floor(r() * (hi - lo)));
        return r;
    }

    // horizontal bands shifted sideways. x1: number of bands
    function slices(c, s, d) {
        const { W, H, r } = c;
        d.set(s);
        const n = 2 + ((c.x1 * 24) | 0);
        for (let i = 0; i < n; i++) {
            const y0 = r.int(0, H), h = r.int(3, ((H / 5) | 0) + 4);
            const dx = ((r() * 2 - 1) * c.amount * W / 2.5) | 0;
            for (let y = y0; y < y0 + h && y < H; y++) {
                const o = y * W;
                for (let x = 0; x < W; x++) d[o + x] = s[o + ((((x - dx) % W) + W) % W)];
            }
        }
    }

    // red and blue pulled apart. x1: vertical part
    function rgbsplit(c, s, d) {
        const { W, H, r } = c;
        const dx = 1 + ((c.amount * W * 0.05 * (0.4 + 0.6 * r())) | 0);
        const dy = (c.x1 * c.amount * H * 0.04 * (r() * 2 - 1)) | 0;
        for (let y = 0; y < H; y++) {
            const ya = ci(y - dy, 0, H - 1) * W, yb = ci(y + dy, 0, H - 1) * W;
            for (let x = 0; x < W; x++) {
                const p = s[y * W + x];
                d[y * W + x] = pack(R(s[ya + ci(x - dx, 0, W - 1)]), G(p), B(s[yb + ci(x + dx, 0, W - 1)]), A(p));
            }
        }
    }

    // rectangles copied from elsewhere in the picture. amount: size, x1: count
    function blocks(c, s, d) {
        const { W, H, r } = c;
        d.set(s);
        const n = 3 + ((c.x1 * 40) | 0);
        for (let i = 0; i < n; i++) {
            const w = Math.min(W, r.int(16, 17 + ((c.amount * W / 3) | 0)));
            const h = Math.min(H, r.int(8, 9 + ((c.amount * H / 4) | 0)));
            const x = r.int(0, W - w + 1), y = r.int(0, H - h + 1);
            const sx = r.int(0, W - w + 1), sy = r.int(0, H - h + 1);
            for (let j = 0; j < h; j++) {
                const so = (sy + j) * W + sx;
                d.set(s.subarray(so, so + w), (y + j) * W + x);
            }
        }
    }

    // runs of pixels brighter than a threshold, sorted by brightness.
    // amount: band height, x1: threshold, x2: number of bands
    function pixelsort(c, s, d) {
        const { W, H, r } = c;
        d.set(s);
        const keys = new Float64Array(W), K = 4294967296;
        const thr = (c.x1 * 700) | 0, n = 1 + ((c.x2 * 6) | 0);
        const lum = p => R(p) + G(p) + B(p);
        for (let i = 0; i < n; i++) {
            const bh = 2 + ((c.amount * H * (0.3 + 0.7 * r())) | 0);
            const y0 = r.int(0, H), x0 = r.int(0, (W / 2) | 0);
            const x1 = Math.min(W, x0 + r.int((W / 4) | 0, W));
            for (let y = y0; y < y0 + bh && y < H; y++) {
                const o = y * W;
                let x = x0;
                while (x < x1) {
                    while (x < x1 && lum(d[o + x]) < thr) x++;
                    const st = x;
                    let k = 0;
                    while (x < x1 && lum(d[o + x]) >= thr) { keys[k++] = lum(d[o + x]) * K + d[o + x]; x++; }
                    if (k > 1) {
                        const run = keys.subarray(0, k).sort();
                        for (let j = 0; j < k; j++) d[o + st + j] = run[j] % K;
                    }
                }
            }
        }
    }

    // one row or column stretched across a strip. amount: width, x1: count, x2: chance of vertical
    function smear(c, s, d) {
        const { W, H, r } = c;
        d.set(s);
        const n = 1 + ((c.x1 * 8) | 0);
        for (let i = 0; i < n; i++) {
            const vertical = r() < c.x2, span = vertical ? W : H;
            const w = r.int(10, 11 + ((c.amount * span / 2) | 0)), p = r.int(0, span - 10);
            if (vertical) {
                for (let y = 0; y < H; y++) {
                    const v = s[y * W + p];
                    for (let x = p; x < p + w && x < W; x++) d[y * W + x] = v;
                }
            } else {
                const row = s.subarray(p * W, p * W + W);
                for (let y = p; y < p + w && y < H; y++) d.set(row, y * W);
            }
        }
    }

    // columns of pixels dripping down. amount: depth, x1: share of columns that move, x2: smoothness
    function melt(c, s, d) {
        const { W, H, r } = c;
        const walk = new Float64Array(W), sm = new Float64Array(W), off = new Int32Array(W);
        let v = 0;
        for (let x = 0; x < W; x++) { v += r() * 2 - 1; walk[x] = v; }
        const k = 1 + ((c.x2 * 40) | 0);
        let lo = Infinity, hi = -Infinity;
        for (let x = 0; x < W; x++) {
            let t = 0, m = 0;
            for (let j = Math.max(0, x - k); j <= Math.min(W - 1, x + k); j++) { t += walk[j]; m++; }
            sm[x] = t / m;
            if (sm[x] < lo) lo = sm[x];
            if (sm[x] > hi) hi = sm[x];
        }
        const depth = c.amount * H;
        for (let x = 0; x < W; x++) off[x] = r() < c.x1 ? ((sm[x] - lo) / (hi - lo + 1e-9) * depth) | 0 : 0;
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const sy = y - off[x];
                d[y * W + x] = s[(sy < 0 ? 0 : sy) * W + x];
            }
    }

    // the picture read with the wrong row width: diagonal tears and colour shifts. amount: how wrong
    function stride(c, s, d) {
        const { W, H, r } = c;
        const bytes = new Uint8Array(s.buffer, s.byteOffset, s.byteLength);
        let dd = 1 + ((c.amount * 60 * r()) | 0);
        if (r() < 0.5) dd = -dd;
        const W3 = W * 3, total = W3 * H;
        let rowlen = W3 + dd * 3 + r.int(0, 3);
        if (rowlen < 3) rowlen = W3;
        const rgb = new Uint8Array(total), line = new Uint8Array(W3);
        for (let i = 0, n = W * H; i < n; i++) {
            rgb[i * 3] = bytes[i * 4]; rgb[i * 3 + 1] = bytes[i * 4 + 1]; rgb[i * 3 + 2] = bytes[i * 4 + 2];
        }
        for (let y = 0; y < H; y++) {
            const base = (y * rowlen) % total;
            let filled = 0;
            while (filled < W3) {
                const col = filled % rowlen, src = (base + col) % total;
                const n = Math.min(W3 - filled, rowlen - col, total - src);
                line.set(rgb.subarray(src, src + n), filled);
                filled += n;
            }
            for (let x = 0; x < W; x++)
                d[y * W + x] = line[x * 3] | (line[x * 3 + 1] << 8) | (line[x * 3 + 2] << 16) | A(s[y * W + x]);
        }
    }

    // pixelated regions. amount: block size, x1: number of regions
    function mosaic(c, s, d) {
        const { W, H, r } = c;
        d.set(s);
        const n = 1 + ((c.x1 * 8) | 0), bs = 4 + ((c.amount * 60) | 0);
        for (let i = 0; i < n; i++) {
            const w = r.int((W / 8) | 0, (W / 2) | 0), h = r.int((H / 8) | 0, (H / 2) | 0);
            const x0 = r.int(0, W - w), y0 = r.int(0, H - h);
            for (let y = y0; y < y0 + h; y++) {
                const sy = (y0 + (((y - y0) / bs) | 0) * bs) * W;
                for (let x = x0; x < x0 + w; x++) d[y * W + x] = s[sy + x0 + (((x - x0) / bs) | 0) * bs];
            }
        }
    }

    // colour bits flipped or dropped. amount: how many bits, x1: chance of XOR (else AND)
    function bitcrush(c, s, d) {
        const { r } = c, n = s.length, steps = 1 + ((c.amount * 6) | 0);
        if (r() < c.x1) {
            let v = (r.int(1, steps + 2) * 0x20) & 0xE0;
            if (!v) v = 0x80;
            const m = v | (v << 8) | (v << 16);
            for (let i = 0; i < n; i++) d[i] = s[i] ^ m;
        } else {
            const keep = (0xFF << Math.min(7, steps)) & 0xFF;
            const m = keep | (keep << 8) | (keep << 16) | 0xFF000000;
            for (let i = 0; i < n; i++) d[i] = s[i] & m;
        }
    }

    // fake JPEG data corruption: from each error on, the rest of the picture shifts block-wise
    // and its colours drift. amount: drift, x1: number of errors, x2: block size
    function databend(c, s, d) {
        const { W, H, r } = c;
        const Bs = c.x2 < 0.33 ? 8 : c.x2 < 0.66 ? 16 : 32;
        const bw = Math.ceil(W / Bs), nb = bw * Math.ceil(H / Bs);
        const k = 1 + ((c.x1 * 10) | 0);
        const pts = Array.from({ length: k }, () => r.int(0, nb)).sort((a, b) => a - b);
        let shift = 0, garbage = 0, pi = 0;
        const drift = [0, 0, 0];
        for (let b = 0; b < nb; b++) {
            while (pi < k && pts[pi] <= b) {
                shift += ((r() * 2 - 1) * bw * 0.5 * c.amount | 0) + r.int(0, 4);
                for (let ch = 0; ch < 3; ch++) drift[ch] += (r() * 2 - 1) * c.amount * 140;
                garbage = (r() * bw * c.amount * 2) | 0;
                pi++;
            }
            const sb = (((b - shift) % nb) + nb) % nb;
            const bx = b % bw, by = (b / bw) | 0, sx = sb % bw, sy = (sb / bw) | 0;
            const d0 = drift[0] | 0, d1 = drift[1] | 0, d2 = drift[2] | 0;
            for (let py = 0; py < Bs; py++) {
                const dy = by * Bs + py;
                if (dy >= H) break;
                const syp = ci(sy * Bs + (garbage > 0 ? 0 : py), 0, H - 1) * W;
                for (let px = 0; px < Bs; px++) {
                    const dx = bx * Bs + px;
                    if (dx >= W) break;
                    const p = s[syp + ci(sx * Bs + px, 0, W - 1)];
                    d[dy * W + dx] = pack(R(p) + d0, G(p) + d1, B(p) + d2, A(p));
                }
            }
            if (garbage > 0) garbage--;
        }
    }

    // dark tones blue, light tones red. amount: mix
    function duotone(c, s, d) {
        const ia = (c.amount * 256) | 0, ib = 256 - ia, lut = new Int32Array(766 * 3);
        for (let v = 0; v < 766; v++) {
            const t = v / 765, k = (1 - t) * Math.min(1, t * 3);
            lut[v * 3] = ((20 * k + 255 * t) | 0) * ia;
            lut[v * 3 + 1] = ((30 * k + 40 * t) | 0) * ia;
            lut[v * 3 + 2] = ((140 * k + 60 * t) | 0) * ia;
        }
        for (let i = 0, n = s.length; i < n; i++) {
            const p = s[i], l = (R(p) + G(p) + B(p)) * 3;
            d[i] = ((R(p) * ib + lut[l]) >> 8) | (((G(p) * ib + lut[l + 1]) >> 8) << 8) |
                   (((B(p) * ib + lut[l + 2]) >> 8) << 16) | A(p);
        }
    }

    // scanlines and video noise. amount: scanline darkness, x1: noise
    function scanlines(c, s, d) {
        const { W, H, r } = c, noise = (c.x1 * 80) | 0;
        let q = (r() * 4294967296) >>> 0;
        for (let y = 0; y < H; y++) {
            const f = y % 3 === 0 ? 1 - 0.6 * c.amount : 1;
            for (let x = 0; x < W; x++) {
                const p = s[y * W + x];
                q = (Math.imul(q, 1664525) + 1013904223) >>> 0;
                const nz = noise ? (((q >>> 24) * noise) / 128 | 0) - noise : 0;
                d[y * W + x] = pack(R(p) * f + nz, G(p) * f + nz, B(p) * f + nz, A(p));
            }
        }
    }

    // a random mix of the others. amount: intensity, x1: favour melting, x2: favour heavy destruction
    function chaos(c, s, d) {
        const { r } = c;
        const fns = [slices, rgbsplit, blocks, pixelsort, smear, melt, stride, mosaic, bitcrush, databend];
        const heavy = 0.3 + 1.7 * c.x2;
        const wts = [5, 4, 4, 2, 3, 2 + 14 * c.x1, 2 * heavy, 2 * heavy, 1.5 * heavy, 4 * heavy];
        const tmp = new Uint32Array(s.length);
        d.set(s);
        const k = 1 + ((r() * (1 + c.amount * 3)) | 0);
        const used = new Set();
        for (let i = 0; i < k; i++) {
            let tot = 0;
            wts.forEach((w, j) => { if (!used.has(j)) tot += w; });
            let x = r() * tot, pick = 0;
            for (let j = 0; j < fns.length; j++) {
                if (used.has(j)) continue;
                pick = j;
                if ((x -= wts[j]) < 0) break;
            }
            used.add(pick);
            const sub = { ...c, amount: c.amount * (0.5 + 0.5 * r()), x1: r(), x2: r(), r: rng((r() * 4294967296) >>> 0) };
            if (pick === 5) sub.x1 = 0.7 + 0.3 * sub.x1;            // melts: most columns move
            tmp.set(d);
            fns[pick](sub, tmp, d);
        }
    }

    // name -> [menu title, function, [setting labels and defaults: amount, x1, x2]]
    const FX = {
        chaos:     ['Chaos', chaos, [['Intensity', 0.5], ['Melt', 0.5], ['Destroy', 0.5]]],
        melt:      ['Melt', melt, [['Depth', 0.35], ['Columns', 0.85], ['Smoothness', 0.3]]],
        databend:  ['Databend', databend, [['Drift', 0.5], ['Errors', 0.3], ['Block size', 0.5]]],
        slices:    ['Slices', slices, [['Shift', 0.5], ['Bands', 0.4]]],
        rgbsplit:  ['RGB split', rgbsplit, [['Distance', 0.5], ['Vertical', 0.2]]],
        blocks:    ['Blocks', blocks, [['Size', 0.5], ['Count', 0.4]]],
        pixelsort: ['Pixel sort', pixelsort, [['Band height', 0.5], ['Threshold', 0.35], ['Bands', 0.3]]],
        smear:     ['Smear', smear, [['Width', 0.5], ['Count', 0.2], ['Vertical', 0.6]]],
        stride:    ['Stride', stride, [['Amount', 0.3]]],
        mosaic:    ['Mosaic', mosaic, [['Block size', 0.5], ['Regions', 0.3]]],
        bitcrush:  ['Bitcrush', bitcrush, [['Bits', 0.5], ['XOR', 0.5]]],
        duotone:   ['Duotone', duotone, [['Mix', 0.8]]],
        scanlines: ['Scanlines', scanlines, [['Darkness', 0.5], ['Noise', 0.3]]],
    };

    // Run effect `name` on ImageData `src`, writing into ImageData `dst` (same size).
    function apply(name, src, dst, values, seed) {
        const fx = FX[name];
        if (!fx) return;
        const s = new Uint32Array(src.data.buffer, src.data.byteOffset, src.width * src.height);
        const d = new Uint32Array(dst.data.buffer, dst.data.byteOffset, dst.width * dst.height);
        fx[1]({ W: src.width, H: src.height, amount: values[0] ?? 0.5, x1: values[1] ?? 0, x2: values[2] ?? 0, r: rng(seed) }, s, d);
    }

    return { FX, apply };
})();

class Layer {
    constructor(w, h, name) {
        this.name    = name || 'Layer';
        this.visible = true;
        this.opacity = 1;
        this.blend   = 'source-over';   // blend mode (canvas composite operation)
        this.x       = 0;
        this.y       = 0;
        this.rotation = 0; // radians
        this.canvas  = document.createElement('canvas');
        this.canvas.width  = w;
        this.canvas.height = h;
        this.ctx = this.canvas.getContext('2d');
    }
    resize(w, h, percentage = null) {

        const old = this.canvas;
        this.canvas = document.createElement('canvas');

        if(percentage) {
            this.canvas.width  = parseFloat(w / percentage);
            this.canvas.height = parseFloat(h / percentage);
            } else {
            this.canvas.width  = w;
            this.canvas.height = h;
        }

        this.ctx = this.canvas.getContext('2d');
        this.ctx.drawImage(old, 0, 0);
    }
}

class Editor {
    constructor() {
        this.mainCanvas = document.getElementById('main-canvas');
        this.thumbCanvas = document.getElementById('thumbnail-canvas');
        this.mainCtx    = this.mainCanvas.getContext('2d');
        this.thumbCtx    = this.thumbCanvas.getContext('2d');

        this.magicWand = new MagicWand(this); // Pass editor reference
        this.currentSelection = null;

        this.layers    = [];
        this.activeIdx = -1;

        // Documents (tabs) - each tab is an independent canvas/document
        this.documents    = [];
        this.activeDocIdx = -1;
        this.docCount     = 0;

        this.tool      = 'pointer';
        this.color     = '#000000';
        this.quality   = 1.0;
        
        // Rect selection
        this.sel        = null;
        this.selDrawing = false;
        this.selStartX  = 0;
        this.selStartY  = 0;
        this.selectedLayers = [];
        
        this.zoomLevel = 1.0;  // NEW: Zoom level
        
        // Undo stack
        this.undoStack = [];
        this.redoStack = [];
        this.maxUndoSteps = 10;
        
        // Circle selection
        this.selCircle        = null; // {cx,cy,rx,ry}

        // Polygon selection: {points:[{x,y}], closed:bool}
        this.selPoly       = null;
        this.selPolyCursor = null;
        // When true, the selection is the inverse of the shape/wand selection
        this.selInverted   = false;
        this.selCircleDrawing = false;
        this.selCircleStartX  = 0;
        this.selCircleStartY  = 0;
        
        this.clipboard = null;
        
        this.eraserDrawing = false;
        this.eraserSize    = 5;
        
        // Layer drag (middle mouse)
        this.dragLayer = null;
        this.dragOffX  = 0;
        this.dragOffY  = 0;
        
        // Rotate tool: the floating, rotating piece (see _beginTransform)
        this.xform = null;
        
        // Pencil
        this.isDrawing = false;
        this.lastPos = {};

        this.shapeTemplates = {
            // Basic shapes
            line: {
                points: [{x: 0, y: 0}, {x: 20, y: 0}],
                smooth: false
            },
            box: {
                points: [
                    {x: 0, y: 0}, {x: 20, y: 0}, {x: 20, y: 20}, {x: 0, y: 20}, {x: 0, y: 0}
                ],
                smooth: false
            },
            triangle: {
                points: [
                    {x: 10, y: 0}, {x: 0, y: 20}, {x: 20, y: 20}, {x: 10, y: 0}
                ],
                smooth: false
            },
        
            // Advanced shapes
            circle: {
                points: Array.from({length: 48}, (_, i) => ({
                    x: 10 + 10 * Math.cos(i * 2 * Math.PI / 48),
                    y: 10 + 10 * Math.sin(i * 2 * Math.PI / 48)
                })),
                smooth: true
            },
            star: {
                points: Array.from({length: 10}, (_, i) => ({
                    x: 10 + (i % 2 === 0 ? 10 : 5) * Math.cos(i * Math.PI / 5),
                    y: 10 + (i % 2 === 0 ? 10 : 5) * Math.sin(i * Math.PI / 5)
                })),
                smooth: false // sharp points
            },
            pentagram: {
                points: Array.from({length: 5}, (_, i) => ({
                    x: 10 + 10 * Math.cos(i * 4 * Math.PI / 5),
                    y: 10 + 10 * Math.sin(i * 4 * Math.PI / 5)
                })),
                smooth: false
            },
            arrow: {
                points: [
                    {x: 0, y: 10}, {x: 15, y: 10}, {x: 15, y: 5}, {x: 20, y: 10},
                    {x: 15, y: 15}, {x: 15, y: 10}, {x: 0, y: 10}
                ],
                smooth: false
            },
        
            // Polygons
            diamond: {
                points: [
                    {x: 10, y: 0}, {x: 20, y: 10}, {x: 10, y: 20}, {x: 0, y: 10}, {x: 10, y: 0}
                ],
                smooth: false
            },
            pentagon: {
                points: Array.from({length: 6}, (_, i) => {
                    const angle = -Math.PI / 2 + (i % 5) * 2 * Math.PI / 5;
                    return { x: 10 + 10 * Math.cos(angle), y: 10 + 10 * Math.sin(angle) };
                }),
                smooth: false
            },
            hexagon: {
                points: Array.from({length: 7}, (_, i) => {
                    const angle = (i % 6) * Math.PI / 3;
                    return { x: 10 + 10 * Math.cos(angle), y: 10 + 10 * Math.sin(angle) };
                }),
                smooth: false
            },
        
            // Symbols
            cross: {
                points: [
                    {x: 7, y: 0}, {x: 13, y: 0}, {x: 13, y: 7}, {x: 20, y: 7}, {x: 20, y: 13},
                    {x: 13, y: 13}, {x: 13, y: 20}, {x: 7, y: 20}, {x: 7, y: 13}, {x: 0, y: 13},
                    {x: 0, y: 7}, {x: 7, y: 7}, {x: 7, y: 0}
                ],
                smooth: false
            },
            lightning: {
                points: [
                    {x: 12, y: 0}, {x: 4, y: 12}, {x: 9, y: 12}, {x: 6, y: 20},
                    {x: 16, y: 8}, {x: 11, y: 8}, {x: 12, y: 0}
                ],
                smooth: false
            },
            house: {
                points: [
                    {x: 0, y: 20}, {x: 0, y: 10}, {x: 10, y: 0}, {x: 20, y: 10}, {x: 20, y: 20}, {x: 0, y: 20}
                ],
                smooth: false
            },
            zigzag: {
                points: [
                    {x: 0, y: 0}, {x: 5, y: 20}, {x: 10, y: 0}, {x: 15, y: 20}, {x: 20, y: 0}
                ],
                smooth: false
            },
        
            // Curves (parametric)
            heart: {
                points: Array.from({length: 41}, (_, i) => {
                    const t = (i / 40) * 2 * Math.PI;
                    const hx = 16 * Math.pow(Math.sin(t), 3);
                    const hy = 13 * Math.cos(t) - 5 * Math.cos(2*t) - 2 * Math.cos(3*t) - Math.cos(4*t);
                    return { x: 10 + hx * 0.55, y: 12 - hy * 0.42 };
                }),
                smooth: true
            },
            spiral: {
                points: Array.from({length: 80}, (_, i) => {
                    const t = (i / 80) * 4 * Math.PI;
                    const r = (i / 80) * 9;
                    return { x: 10 + r * Math.cos(t), y: 10 + r * Math.sin(t) };
                }),
                smooth: true,
                closed: false // open curve, don't wrap back to start
            },
            infinity: {
                points: Array.from({length: 64}, (_, i) => {
                    const t = (i % 64) * 2 * Math.PI / 64;
                    const denom = 1 + Math.sin(t) ** 2;
                    return { x: 10 + 9 * Math.cos(t) / denom, y: 10 + 9 * Math.sin(t) * Math.cos(t) / denom };
                }),
                smooth: true
            },
            gear: {
                points: Array.from({length: 33}, (_, i) => {
                    const angle = (i % 32) * Math.PI / 16;
                    const r = i % 2 === 0 ? 10 : 7;
                    return { x: 10 + r * Math.cos(angle), y: 10 + r * Math.sin(angle) };
                }),
                smooth: false // teeth need to stay sharp
            },
        };
        
        this.textPending = null;
        this.lastX = null;
        this.lastY = null; 
        this.speed = 0.001;
        this.shiftKey = false; // tracks whether Shift is currently held, used for straight-line brush strokes
        this._init();
}

get activeLayer() { return this.layers[this.activeIdx] || null; }

_init() {
    this._bindToolbar();
    this._bindCanvas();
    this._bindKeys();
    this._bindUI();
    this._bindTabs();
    this._bindLayerEvents();
    this._initBrushes();
    this._newDocument('Untitled-1');
    this._initAutosave();
    this._render();
    this._showToolOptions();
}

/* ------------DOCUMENT / TAB MANAGEMENT ------------*/

_bindTabs() {
    document.getElementById('add-tab').addEventListener('click', () => {
        // Like Photoshop: a new document takes the size of what is on the clipboard.
        const size = this._clipboardSize();
        this._newDocument(`Untitled-${this.docCount + 1}`, size ? size.w : undefined, size ? size.h : undefined);
    });
}

// Width/height of the clipboard contents, or null when it is empty.
_clipboardSize() {
    const b = this._clipboardBounds();
    return b ? { w: b.w, h: b.h } : null;
}

// Bounds of the clipboard contents at the position they were copied from.
_clipboardBounds() {
    const c = this.clipboard;
    if (!c) return null;
    if (c.type === 'canvas' && c.canvas) {
        return { x: c.worldX, y: c.worldY, w: c.canvas.width, h: c.canvas.height };
    }
    if (c.type === 'layers' && c.layers && c.layers.length) {
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const l of c.layers) {
            x1 = Math.min(x1, l.x); y1 = Math.min(y1, l.y);
            x2 = Math.max(x2, l.x + l.canvas.width); y2 = Math.max(y2, l.y + l.canvas.height);
        }
        return { x: x1, y: y1, w: Math.round(x2 - x1), h: Math.round(y2 - y1) };
    }
    if (c.w && c.h) return { x: c.worldX || 0, y: c.worldY || 0, w: c.w, h: c.h };
    return null;
}

// Snapshot the live editor state back into the currently active document object
_saveActiveDocState() {
    if (this.activeDocIdx < 0 || !this.documents[this.activeDocIdx]) return;
    const doc = this.documents[this.activeDocIdx];
    doc.layers        = this.layers;
    doc.activeIdx      = this.activeIdx;
    doc.undoStack       = this.undoStack;
    doc.redoStack       = this.redoStack;
    doc.zoomLevel       = this.zoomLevel;
    doc.width           = this.mainCanvas.width;
    doc.height          = this.mainCanvas.height;
    doc.selectedLayers  = this.selectedLayers;
}

// Create a brand-new blank document, add its tab, and switch to it
_newDocument(name, width, height) {
    this._commitTransform();
    this.docCount++;
    this._saveActiveDocState();

    const clampSize = v => Math.max(1, Math.min(8000, Math.round(v)));
    const w = width ? clampSize(width) : 1200;
    const h = height ? clampSize(height) : 700;
    const doc = {
        id: `doc${this.docCount}`,
        name: name || `Untitled-${this.docCount}`,
        layers: [],
        activeIdx: -1,
        undoStack: [],
        redoStack: [],
        zoomLevel: 1.0,
        width: w,
        height: h,
        selectedLayers: []
    };

    this.documents.push(doc);
    this.activeDocIdx = this.documents.length - 1;

    // Load it as the live state, then give it its background layer
    this.layers = doc.layers;
    this.activeIdx = doc.activeIdx;
    this.undoStack = doc.undoStack;
    this.redoStack = doc.redoStack;
    this.zoomLevel = doc.zoomLevel;
    this.selectedLayers = doc.selectedLayers;
    this.mainCanvas.width = w;
    this.mainCanvas.height = h;

    this._addLayer('Background');
    doc.layers = this.layers;
    doc.activeIdx = this.activeIdx;
    // a new document starts with nothing to undo (not even its background layer)
    this.undoStack.length = 0;

    this._refreshTabsUI();
    this._refreshLayersPanel();
    this._updateCanvasSizeUI();
    this._updateUndoButtons();
    this._render();
}

// Switch the live editor state to a different document/tab
_switchToDoc(idx) {
    if (idx === this.activeDocIdx) return;
    if (idx < 0 || idx >= this.documents.length) return;
    this._commitTransform();

    this._saveActiveDocState();

    const doc = this.documents[idx];
    this.activeDocIdx = idx;
    this.layers = doc.layers;
    this.activeIdx = doc.activeIdx;
    this.undoStack = doc.undoStack;
    this.redoStack = doc.redoStack || (doc.redoStack = []);
    this.zoomLevel = doc.zoomLevel;
    this.selectedLayers = doc.selectedLayers || [];
    this.mainCanvas.width = doc.width;
    this.mainCanvas.height = doc.height;

    this.sel = null;
    this.selCircle = null;
    this.currentSelection = null;
    this.magicWandSelection = null;
    this.selPoly = null;
    this.selPolyCursor = null;
    this.selInverted = false;

    this._refreshTabsUI();
    this._refreshLayersPanel();
    this._updateCanvasSizeUI();
    this._updateUndoButtons();
    this._render();
}

_closeDocument(idx) {

    this._commitTransform();
    if (this.documents.length <= 1) return; // always keep at least one document open

    const wasActive = idx === this.activeDocIdx;
    this.documents.splice(idx, 1);

    if (wasActive) {
        const newIdx = Math.min(idx, this.documents.length - 1);
        this.activeDocIdx = -1; // force a full switch (nothing to save back into)
        this._switchToDoc(newIdx);
    } else {
        if (idx < this.activeDocIdx) this.activeDocIdx--;
        this._refreshTabsUI();
    }
}

_updateCanvasSizeUI() {
    document.getElementById('inputW').value = this.mainCanvas.width;
    document.getElementById('inputH').value = this.mainCanvas.height;
    document.getElementById('statusSize').textContent = `Canvas: ${this.mainCanvas.width} × ${this.mainCanvas.height}`;

    const maxThumbWidth = 600;
    const ratio = this.mainCanvas.width / this.mainCanvas.height;
    const thumbWidth = Math.min(maxThumbWidth, this.mainCanvas.width);
    const thumbHeight = Math.floor(thumbWidth / ratio);
    this.thumbCanvas.width = thumbWidth;
    this.thumbCanvas.height = thumbHeight;
}

_refreshTabsUI() {
    this._scheduleAutosave();
    const tabsEl = document.getElementById('tabs');
    tabsEl.innerHTML = '';

    this.documents.forEach((doc, idx) => {
        const tab = document.createElement('div');
        tab.className = 'tab' + (idx === this.activeDocIdx ? ' tabfocus' : '');
        tab.title = doc.name;

        const nameEl = document.createElement('span');
        nameEl.className = 'tabName';
        nameEl.textContent = doc.name;
        nameEl.addEventListener('click', () => this._switchToDoc(idx));

        const closeEl = document.createElement('button');
        closeEl.className = 'tabClose';
        closeEl.textContent = '×';
        closeEl.title = 'Close document';
        closeEl.addEventListener('click', (e) => {
            e.stopPropagation();
            this._closeDocument(idx);
        });

        tab.appendChild(nameEl);
        tab.appendChild(closeEl);
        tab.addEventListener('click', () => this._switchToDoc(idx));

        tabsEl.appendChild(tab);
    });
}

/* ----------------------------------------------------------*/

handleMagicWandClick(x, y) {
    this.currentSelection = this.magicWand.select(x, y);
    this.magicWandSelection = this.magicWand.select(x, y);
    this._render();
}

_drawShape(value) {
    this.saveState();

    const nl = this._addLayer(`Shape: ${value}`)
    const l = this.activeLayer;
    nl.canvas.width = this.mainCanvas.width;
    nl.canvas.height = this.mainCanvas.height;
    nl.ctx = nl.canvas.getContext('2d');
    nl.x = this.activeLayer.x;
    nl.y = this.activeLayer.y;

    nl.ctx.strokeStyle = document.getElementById('colorPicker').value || '#000000';
    nl.ctx.lineWidth = Math.max(1, parseInt(document.getElementById('brushsize').value) || 2);

    const shapeData = this.shapeTemplates[value];
    if (!shapeData) return;
    const template = shapeData.points;

    const layer = this.activeLayer;
    const canvasW = this.mainCanvas.width;
    const canvasH = this.mainCanvas.height;
    const shapeDiameter = 20; // template points span roughly 0-20 units (centered at 10, radius ~9-10)
    const scale = (Math.min(canvasW, canvasH) * 0.7) / shapeDiameter;
    const x = canvasW / 2 - layer.x;
    const y = canvasH / 2 - layer.y;

    const pts = template.map(point => ({
        x: x + (point.x - 10) * scale,
        y: y + (point.y - 10) * scale
    }));

    nl.ctx.beginPath();
    nl.ctx.moveTo(pts[0].x, pts[0].y);

    if (shapeData.smooth) {
        // Smooth curve through midpoints
        for (let i = 1; i < pts.length - 1; i++) {
            const midX = (pts[i].x + pts[i + 1].x) / 2;
            const midY = (pts[i].y + pts[i + 1].y) / 2;
            nl.ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
        }
        // Handle last segment
        const last = pts[pts.length - 1];
        nl.ctx.quadraticCurveTo(last.x, last.y, pts[0].x, pts[0].y);
    } else {
        for (let i = 1; i < pts.length; i++) {
            nl.ctx.lineTo(pts[i].x, pts[i].y);
        }
    }

    nl.ctx.closePath();
    nl.ctx.stroke();
    this._refreshLayersPanel();
    this._render();
}

startDrawing(e,x,y) {
    this.saveState();
    this.isDrawing = true;
    this.tool = 'brush';
    const layer = this.activeLayer;
    this.lastPos = layer ? { x: x - layer.x, y: y - layer.y } : { x, y };

    this.straightLineAnchor = { ...this.lastPos };
    this._prevShiftKey = this.shiftKey;
    // The stroke is painted on its own canvas and put on the layer when it is
    // finished, at the brush opacity. So a stroke crossing itself does not get
    // darker, as in other editors. The canvas is clipped to the selection.
    this._stroke = null;
    this._strokeSnapshot = null;
    if (layer) {
        const c = document.createElement('canvas');
        c.width = layer.canvas.width;
        c.height = layer.canvas.height;
        const g = c.getContext('2d');
        const clip = this._selectionClipPath(layer);
        if (clip) g.clip(clip.path, clip.rule);
        const op = parseInt(document.getElementById('brushopacity').value, 10);
        this._stroke = { layer, canvas: c, ctx: g, opacity: (op > 0 ? Math.min(op, 100) : 100) / 100 };
        this._strokeSnapshot = g.getImageData(0, 0, c.width, c.height);
    }

    this._smoothPoints = [{ ...this.lastPos }];

    this._firstPressureSample = true;
    this._smoothedPressure = 0.5;

    // image brushes: the first dab goes exactly where the stroke starts
    this._stampCarry = null;
    this._stampSeed = (Math.random() * 2 ** 32) >>> 0;
    this._stampRng = this._makeRng(this._stampSeed);

    this.draw(e);
}

draw(e) {
    if (!this.isDrawing) return;
    e.preventDefault(); // Prevent scrolling on touch devices
    this.tool = 'brush';
    const layer = this.activeLayer;
    if (!layer || !this._stroke) return;
    const ctx = this._stroke.ctx;
    const { x: cx, y: cy } = this._canvasXY(e);
    const x = cx - layer.x, y = cy - layer.y;

    if (this.shiftKey !== this._prevShiftKey) {
        this.straightLineAnchor = { ...this.lastPos };
        this._strokeSnapshot = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
        this._prevShiftKey = this.shiftKey;
        this._smoothPoints = [{ ...this.lastPos }];
    }

    function syncBrushSettings() {
        return {
            brushType:  document.getElementById('brushtype').value || '1',
            brushColor: document.getElementById('colorPicker').value || '#000000',
            brushSize:  document.getElementById('brushsize').value || '1'
        };
    }

    const { brushType, brushColor, brushSize } = syncBrushSettings();

    let rawPressure = (e.pressure !== undefined && e.pressure > 0) ? e.pressure : 0.5;

    if (this._firstPressureSample) {
        rawPressure = 0.5;
        this._firstPressureSample = false;
        this._smoothedPressure = rawPressure;
    } else {
        this._smoothedPressure += (rawPressure - this._smoothedPressure) * 0.3;
    }
    const pressure = this._smoothedPressure;
    const pressureWidth = Math.max(1, brushSize * (0.4 + pressure * 1.2));

    const tip = this._brushTip(brushType);

    if (this.shiftKey && tip) {
        // straight line of dabs; the same seed each time, so the preview does not flicker
        ctx.putImageData(this._strokeSnapshot, 0, 0);
        this._stampRng = this._makeRng(this._stampSeed);
        this._stampCarry = null;
        this._stampLine(ctx, tip, this.straightLineAnchor, { x, y }, pressureWidth, brushColor);
        this.lastPos = { x, y };
        this._render();
        return;
    }

    if (tip) {
        this._stampLine(ctx, tip, this.lastPos, { x, y }, pressureWidth, brushColor);
        this.lastPos = { x, y };
        this._render();
        return;
    }

    if (this.shiftKey) {
        ctx.putImageData(this._strokeSnapshot, 0, 0);
        ctx.beginPath();
        ctx.moveTo(this.straightLineAnchor.x, this.straightLineAnchor.y);
        ctx.lineTo(x, y);
        ctx.strokeStyle = brushColor;
        ctx.lineWidth = pressureWidth;
        ctx.lineCap = 'round';
        ctx.stroke();

        this.lastPos = { x, y };
        this._render();
        return;
    }

    switch(brushType) {
        case '1':
        case '2': {
            this._smoothPoints.push({ x, y });
            if (this._smoothPoints.length > 3) this._smoothPoints.shift();

            ctx.strokeStyle = brushColor;
            ctx.lineWidth = pressureWidth;
            ctx.lineCap = brushType === '1' ? 'round' : 'square';
            ctx.lineJoin = 'round';

            if (this._smoothPoints.length === 3) {
                const [p0, p1, p2] = this._smoothPoints;
                const mid1 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
                const mid2 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
                ctx.beginPath();
                ctx.moveTo(mid1.x, mid1.y);
                ctx.quadraticCurveTo(p1.x, p1.y, mid2.x, mid2.y);
                ctx.stroke();
            } else {
                ctx.beginPath();
                ctx.moveTo(this.lastPos.x, this.lastPos.y);
                ctx.lineTo(x, y);
                ctx.stroke();
            }
        break;
        }
        case '3':
        ctx.fillStyle = brushColor;
        for (let i = 0; i <  brushSize; i++) {
            const offsetX = (Math.random() - 0.3) * brushSize;
            const offsetY = (Math.random() - 0.3) * brushSize;
            ctx.beginPath();
            ctx.arc(x + offsetX, y + offsetY, 1, 0, Math.PI * 2);
            ctx.fill();
        }
        break;
        case '4':
        ctx.fillStyle = brushColor;
        for (let i = 0; i <  brushSize; i++) {
            const offsetX = (Math.random()) * brushSize * 22;
            const offsetY = (Math.random()) * brushSize * 2;
            ctx.beginPath();
            ctx.arc(x + offsetX + Math.PI * 2, y + Math.PI * 2, 1, 0, Math.PI * 2);
            ctx.arc(x + offsetX + Math.PI * 2, y + Math.PI * 2, 1, 0, Math.PI * 2);
            ctx.arc(x + offsetX + Math.PI * 2, y + Math.PI * 2, 1, 0, Math.PI * 2);
            ctx.fill();
        }
        break;
    }

    this.lastPos = { x, y };
    this._render();
}

stopDrawing() {
    // the undo step was saved when the stroke started
    this._endSelectionClip();
    const st = this._stroke;
    if (st) {
        const g = st.layer.ctx;
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = st.opacity;
        g.globalCompositeOperation = 'source-over';
        g.drawImage(st.canvas, 0, 0);
        g.restore();
        this._stroke = null;
    }
    this.isDrawing = false;
    this._strokeSnapshot = null;
    this.straightLineAnchor = null;
    this._smoothPoints = null;
    this._render();
}

/* ------------ IMAGE BRUSHES (presets and custom) ------------
   A brush tip is a white image whose alpha is the shape of one dab. A stroke
   stamps the tip along the path, every `spacing` x size pixels, tinted with the
   current colour. Presets are drawn here in code; custom tips come from an
   image file or from the selection and are kept in localStorage. */

_initBrushes() {
    this.brushTips = new Map();      // id -> tip
    this._tintCache = new Map();     // "id|colour" -> tinted canvas

    const presets = [
        ['soft',     'Soft round', { spacing: 0.08 }],
        ['airbrush', 'Airbrush',   { spacing: 0.05, opacity: 0.12 }],
        ['chalk',    'Chalk',      { spacing: 0.15, rotate: 'random' }],
        ['charcoal', 'Charcoal',   { spacing: 0.08, rotate: 'direction', opacity: 0.7 }],
        ['bristle',  'Bristle',    { spacing: 0.04, rotate: 'direction', opacity: 0.6 }],
        ['splatter', 'Splatter',   { spacing: 0.7,  rotate: 'random', scatter: 0.6, sizeJitter: 0.5 }],
        ['leaves',   'Leaves',     { spacing: 0.9,  rotate: 'random', scatter: 0.7, sizeJitter: 0.5 }],
        ['stars',    'Stars',      { spacing: 1.1,  rotate: 'random', scatter: 0.8, sizeJitter: 0.6 }],
        ['grass',    'Grass',      { spacing: 0.35, scatter: 0.3, sizeJitter: 0.4 }],
        // abstract textures
        ['film',      'Old film',       { group: 'abstract', spacing: 0.6,  scatter: 0.3, sizeJitter: 0.2, opacity: 0.85 }],
        ['grain',     'Film grain',     { group: 'abstract', spacing: 0.3,  rotate: 'random', opacity: 0.7 }],
        ['sand',      'Sand',           { group: 'abstract', spacing: 0.35, rotate: 'random', scatter: 0.3, sizeJitter: 0.3 }],
        ['dust',      'Dust & specks',  { group: 'abstract', spacing: 0.9,  rotate: 'random', scatter: 0.9, sizeJitter: 0.5 }],
        ['scratches', 'Scratches',      { group: 'abstract', spacing: 0.6,  rotate: 'random', scatter: 0.4, sizeJitter: 0.3, opacity: 0.8 }],
        ['hatch',     'Crosshatch',     { group: 'abstract', spacing: 0.5,  opacity: 0.8 }],
        ['halftone',  'Halftone dots',  { group: 'abstract', spacing: 0.55 }],
        ['bubbles',   'Bubbles',        { group: 'abstract', spacing: 0.8,  rotate: 'random', scatter: 0.8, sizeJitter: 0.6 }],
        ['glitch',    'Glitch',         { group: 'abstract', spacing: 0.45, scatter: 0.3, sizeJitter: 0.3 }],
        ['confetti',  'Confetti',       { group: 'abstract', spacing: 0.9,  rotate: 'random', scatter: 1,   sizeJitter: 0.4 }],
        ['squiggle',  'Squiggles',      { group: 'abstract', spacing: 0.7,  rotate: 'random', scatter: 0.5, sizeJitter: 0.4 }],
        ['cells',     'Cells',          { group: 'abstract', spacing: 0.7,  rotate: 'random', scatter: 0.4, sizeJitter: 0.3 }],
    ];
    const groups = {
        preset:   document.getElementById('presetBrushGroup'),
        abstract: document.getElementById('abstractBrushGroup'),
    };
    for (const [id, name, opts] of presets) {
        // presets are drawn at the resolution they are used at (see _tipMask)
        const tip = { id: 'tip:' + id, name, preset: id, masks: new Map(), spacing: 0.25, ...opts };
        this.brushTips.set(tip.id, tip);
        groups[opts.group || 'preset'].appendChild(new Option(name, tip.id));
    }

    this._loadCustomBrushes();
    this._loadArtBrushes();
    this._loadBundledFontList();

    const typeSel = document.getElementById('brushtype');
    typeSel.addEventListener('change', () => {
        // art brushes start out in their own colours; untick to paint them in the chosen colour
        const tip = this._brushTip(typeSel.value);
        if (tip && tip.art) document.getElementById('brushImageColours').checked = true;
        this._updateBrushControls();
    });
    document.getElementById('brushopacity').addEventListener('input', e => this._setBrushOpacity(e.target.value));
    document.getElementById('btnBrushLoad').addEventListener('click', () => {
        const f = document.getElementById('brushFile');
        f.value = '';
        f.click();
    });
    document.getElementById('brushFile').addEventListener('change', e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            this._addCustomBrush(img, file.name.replace(/\.[^.]+$/, '') || 'Brush');
        };
        img.onerror = () => { URL.revokeObjectURL(url); alert('This file could not be read as an image.'); };
        img.src = url;
    });
    document.getElementById('btnBrushFromSel').addEventListener('click', () => {
        const piece = this._selectionImage();
        if (!piece) { alert('Select part of the active layer first, then make a brush from it.'); return; }
        const names = new Set([...this.brushTips.values()].map(t => t.name));
        let n = 1;
        while (names.has('Selection ' + n)) n++;
        this._addCustomBrush(piece.canvas, 'Selection ' + n);
    });
    document.getElementById('btnBrushDelete').addEventListener('click', () => {
        const tip = this.brushTips.get(typeSel.value);
        if (!tip || !tip.custom) return;
        if (!confirm('Remove the brush "' + tip.name + '"?')) return;
        this.brushTips.delete(tip.id);
        typeSel.querySelector('option[value="' + CSS.escape(tip.id) + '"]')?.remove();
        this._saveCustomBrushes();
        typeSel.value = '1';
        this._updateBrushControls();
    });
    this._updateBrushControls();
}

_setBrushOpacity(pct) {
    const el = document.getElementById('brushopacity');
    el.value = pct;
    document.getElementById('brushopacityValue').textContent = `${el.value}%`;
}

// The tip for a brush type value, or null for the basic brushes.
_brushTip(type) {
    return this.brushTips ? this.brushTips.get(type) || null : null;
}

// Show "Image colours" for custom and art brushes, "Remove brush" only for custom ones.
_updateBrushControls() {
    const tip = this._brushTip(document.getElementById('brushtype').value);
    const custom = !!(tip && tip.custom);
    document.getElementById('brushImageColoursWrap').hidden = !(custom || (tip && tip.art));
    document.getElementById('btnBrushDelete').hidden = !custom;
    document.getElementById('customBrushGroup').hidden =
        ![...this.brushTips.values()].some(t => t.custom);
}

// Small seeded random generator (mulberry32), so a straight-line preview
// looks the same every time it is redrawn.
_makeRng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Draw a preset tip: white shapes on transparent, S x S pixels. The shapes are
// described on a 128 x 128 grid and scaled, so they stay sharp at any size.
_drawPresetTip(id, S = 128) {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    const rnd = this._makeRng(id.length * 7919 + id.charCodeAt(0));
    const k = S / 128;
    g.fillStyle = g.strokeStyle = '#fff';
    const radial = (stops) => {
        const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        stops.forEach(([o, a]) => gr.addColorStop(o, `rgba(255,255,255,${a})`));
        g.fillStyle = gr;
        g.fillRect(0, 0, 128, 128);
    };
    const grain = (inside, density) => {
        // speckled pixels inside a shape: texture for chalk and charcoal.
        // One speck per pixel at every resolution, so big brushes get fine grain.
        const d = g.createImageData(S, S);
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            if (!inside(x / k, y / k) || rnd() > density) continue;
            const i = (y * S + x) * 4;
            d.data[i] = d.data[i + 1] = d.data[i + 2] = 255;
            d.data[i + 3] = 120 + rnd() * 135;
        }
        g.putImageData(d, 0, 0);
    };
    const pixels = (alphaAt) => {
        // per-pixel texture: alphaAt(x, y) gives 0..255, in 128 x 128 coordinates
        const d = g.createImageData(S, S);
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const a = alphaAt(x / k, y / k);
            if (a <= 0) continue;
            const i = (y * S + x) * 4;
            d.data[i] = d.data[i + 1] = d.data[i + 2] = 255;
            d.data[i + 3] = Math.min(255, a);
        }
        g.putImageData(d, 0, 0);
    };
    // a soft edge: 1 in the middle, fading to 0 at radius 64
    const falloff = (x, y) => Math.max(0, 1 - Math.hypot(x - 64, y - 64) / 64);
    // a random point, bunched towards the middle
    const gauss = (spread) => 64 + (rnd() + rnd() + rnd() - 1.5) * spread;
    const line = (x1, y1, x2, y2, w, a) => {
        g.globalAlpha = a; g.lineWidth = w;
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    };
    const dot = (x, y, r, a = 1) => {
        g.globalAlpha = a;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    };
    g.scale(k, k);   // vector shapes below use 128 x 128 coordinates
    switch (id) {
        case 'soft':     radial([[0, 1], [0.5, 0.6], [1, 0]]); break;
        case 'airbrush': radial([[0, 1], [1, 0]]); break;
        case 'chalk':
            grain((x, y) => (x - 64) ** 2 + (y - 64) ** 2 < (58 + rnd() * 6) ** 2, 0.45);
            break;
        case 'charcoal':
            // a flat stick: wide across the stroke, thin along it
            grain((x, y) => ((x - 64) / 22) ** 2 + ((y - 64) / 62) ** 2 < 1, 0.55);
            break;
        case 'bristle':
            // hair tips in a row across the stroke
            for (let i = 0; i < 26; i++) {
                const y = 6 + rnd() * 116, r = 1.5 + rnd() * 3.5;
                g.globalAlpha = 0.4 + rnd() * 0.6;
                g.beginPath(); g.arc(64 + (rnd() - 0.5) * 10, y, r, 0, Math.PI * 2); g.fill();
            }
            break;
        case 'splatter':
            g.beginPath(); g.arc(64, 64, 22, 0, Math.PI * 2); g.fill();
            for (let i = 0; i < 40; i++) {
                const a = rnd() * Math.PI * 2, d = 24 + rnd() * 38, r = 1 + rnd() * 5 * (1 - d / 64);
                g.beginPath(); g.arc(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, Math.max(1, r), 0, Math.PI * 2); g.fill();
            }
            break;
        case 'leaves':
            g.beginPath();
            g.moveTo(64, 4);
            g.quadraticCurveTo(124, 64, 64, 124);
            g.quadraticCurveTo(4, 64, 64, 4);
            g.fill();
            g.globalCompositeOperation = 'destination-out';
            g.lineWidth = 3;
            g.beginPath(); g.moveTo(64, 12); g.lineTo(64, 118); g.stroke();
            break;
        case 'stars': {
            g.beginPath();
            for (let i = 0; i < 10; i++) {
                const r = i % 2 ? 24 : 62, a = -Math.PI / 2 + i * Math.PI / 5;
                g.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
            }
            g.closePath(); g.fill();
            break;
        }
        case 'grass':
            g.lineCap = 'round';
            for (let i = 0; i < 9; i++) {
                const x = 30 + rnd() * 68, h = 50 + rnd() * 70, lean = (rnd() - 0.5) * 50;
                g.lineWidth = 2 + rnd() * 3;
                g.beginPath();
                g.moveTo(x, 126);
                g.quadraticCurveTo(x + lean * 0.2, 126 - h / 2, x + lean, 126 - h);
                g.stroke();
            }
            break;

        case 'film': {
            // a frame of old film: faint grain, vertical scratches, dust and a hair
            pixels((x, y) => rnd() < 0.18 ? 30 + rnd() * 70 : 0);
            g.lineCap = 'round';
            for (let i = 0; i < 6; i++) {
                const x = 8 + rnd() * 112, y1 = rnd() * 40, y2 = 88 + rnd() * 40;
                line(x, y1, x + (rnd() - 0.5) * 6, y2, 0.4 + rnd() * 1.2, 0.35 + rnd() * 0.6);
            }
            for (let i = 0; i < 14; i++) dot(rnd() * 128, rnd() * 128, 0.5 + rnd() * 2.5, 0.5 + rnd() * 0.5);
            g.globalAlpha = 0.8; g.lineWidth = 0.8;
            g.beginPath();
            let hx = 20 + rnd() * 88, hy = 20 + rnd() * 88;
            g.moveTo(hx, hy);
            for (let i = 0; i < 4; i++) {
                g.quadraticCurveTo(hx + (rnd() - 0.5) * 50, hy + (rnd() - 0.5) * 50, hx += (rnd() - 0.5) * 40, hy += (rnd() - 0.5) * 40);
            }
            g.stroke();
            break;
        }
        case 'grain':
            pixels((x, y) => { const f = falloff(x, y); return rnd() < f * 0.6 ? (60 + rnd() * 195) * f : 0; });
            break;
        case 'sand':
            for (let i = 0; i < 420; i++) {
                const x = gauss(70), y = gauss(70);
                if (Math.hypot(x - 64, y - 64) > 62) continue;
                dot(x, y, 0.3 + rnd() ** 3 * 2.2, 0.35 + rnd() * 0.65);
            }
            break;
        case 'dust':
            for (let i = 0; i < 60; i++) dot(gauss(70), gauss(70), 0.3 + rnd() ** 4 * 3.5, 0.4 + rnd() * 0.6);
            g.lineCap = 'round';
            for (let i = 0; i < 3; i++) {
                const x = 20 + rnd() * 88, y = 20 + rnd() * 88, a = rnd() * Math.PI, l = 6 + rnd() * 16;
                line(x, y, x + Math.cos(a) * l, y + Math.sin(a) * l, 0.6, 0.7);
            }
            break;
        case 'scratches':
            g.lineCap = 'round';
            for (let i = 0; i < 14; i++) {
                const a = (rnd() - 0.5) * 0.5, l = 30 + rnd() * 90, x = gauss(60), y = gauss(80);
                line(x - Math.cos(a) * l / 2, y - Math.sin(a) * l / 2, x + Math.cos(a) * l / 2, y + Math.sin(a) * l / 2,
                     0.3 + rnd() * 1.3, 0.3 + rnd() * 0.7);
            }
            break;
        case 'hatch':
            g.save();
            g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.clip();
            g.lineCap = 'round';
            for (let i = -128; i < 256; i += 9) {
                line(i, 0, i + 128, 128, 1.4, 0.6 + rnd() * 0.4);
                line(i + 128, 0, i, 128, 1.4, 0.6 + rnd() * 0.4);
            }
            g.restore();
            break;
        case 'halftone':
            for (let y = 6; y < 128; y += 12) for (let x = 6; x < 128; x += 12) {
                const f = falloff(x, y);
                if (f > 0) dot(x, y, 5.5 * Math.sqrt(f));
            }
            break;
        case 'bubbles':
            for (let i = 0; i < 9; i++) {
                const r = 4 + rnd() * 20, x = 64 + (rnd() - 0.5) * (120 - 2 * r), y = 64 + (rnd() - 0.5) * (120 - 2 * r);
                g.globalAlpha = 0.5 + rnd() * 0.5;
                g.lineWidth = 1 + rnd() * 2;
                g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
                dot(x - r * 0.4, y - r * 0.4, Math.max(0.6, r * 0.15), 0.8);   // shine
            }
            break;
        case 'glitch':
            for (let i = 0; i < 16; i++) {
                const y = rnd() * 124, h = 1 + rnd() ** 2 * 10, w = 20 + rnd() * 100, x = (128 - w) * rnd();
                g.globalAlpha = 0.3 + rnd() * 0.7;
                g.fillRect(x, y, w, h);
            }
            break;
        case 'confetti':
            for (let i = 0; i < 18; i++) {
                const x = gauss(70), y = gauss(70), sz = 3 + rnd() * 7;
                g.save();
                g.translate(x, y); g.rotate(rnd() * Math.PI);
                g.globalAlpha = 0.6 + rnd() * 0.4;
                const kind = Math.floor(rnd() * 3);
                if (kind === 0) g.fillRect(-sz / 2, -sz / 4, sz, sz / 2);
                else if (kind === 1) { g.beginPath(); g.moveTo(0, -sz / 2); g.lineTo(sz / 2, sz / 2); g.lineTo(-sz / 2, sz / 2); g.fill(); }
                else { g.beginPath(); g.arc(0, 0, sz / 3, 0, Math.PI * 2); g.fill(); }
                g.restore();
            }
            break;
        case 'squiggle':
            g.lineCap = 'round'; g.lineJoin = 'round';
            for (let i = 0; i < 4; i++) {
                g.globalAlpha = 0.5 + rnd() * 0.5;
                g.lineWidth = 1.5 + rnd() * 3;
                let x = 10 + rnd() * 30, y = 20 + rnd() * 88;
                g.beginPath(); g.moveTo(x, y);
                while (x < 110) {
                    const nx = x + 8 + rnd() * 12;
                    g.quadraticCurveTo((x + nx) / 2, y + (rnd() - 0.5) * 40, nx, y += (rnd() - 0.5) * 10);
                    x = nx;
                }
                g.stroke();
            }
            break;
        case 'cells': {
            // cell walls: pixels close to the line halfway between their two nearest
            // seed points. Worked out at up to 512 px and scaled (it is slow per pixel).
            const seeds = Array.from({ length: 14 }, () => [8 + rnd() * 112, 8 + rnd() * 112]);
            const R = Math.min(S, 512), q = R / 128, wall = 0.9;
            const tmp = document.createElement('canvas');
            tmp.width = tmp.height = R;
            const tc = tmp.getContext('2d');
            const d = tc.createImageData(R, R);
            for (let py = 0; py < R; py++) for (let px = 0; px < R; px++) {
                const x = px / q, y = py / q;
                let a = -1, b = -1, d1 = 1e9, d2 = 1e9;
                seeds.forEach(([sx, sy], i) => {
                    const dd = (x - sx) ** 2 + (y - sy) ** 2;
                    if (dd < d1) { d2 = d1; b = a; d1 = dd; a = i; } else if (dd < d2) { d2 = dd; b = i; }
                });
                // distance to the bisector of the two nearest seeds
                const gap = Math.hypot(seeds[a][0] - seeds[b][0], seeds[a][1] - seeds[b][1]);
                const toWall = (d2 - d1) / (2 * gap);
                const f = falloff(x, y);
                if (toWall >= wall + 0.6 || f <= 0) continue;
                const edge = Math.min(1, (wall + 0.6 - toWall) / 0.6);   // anti-aliased edge
                const i = (py * R + px) * 4;
                d.data[i] = d.data[i + 1] = d.data[i + 2] = 255;
                d.data[i + 3] = 255 * edge * Math.min(1, f * 3);
            }
            tc.putImageData(d, 0, 0);
            g.save();
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.imageSmoothingQuality = 'high';
            g.drawImage(tmp, 0, 0, S, S);
            g.restore();
            break;
        }
    }
    return c;
}

// Turn an image into a tip. A picture with transparency uses its alpha as the
// shape; a fully opaque picture uses its darkness (black paints, white does not),
// as in other editors. Transparent edges are cropped and big images scaled down.
_makeTip(img, name) {
    const MAX = 1024;
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) return null;
    const k = Math.min(1, MAX / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));

    const src = document.createElement('canvas');
    src.width = w; src.height = h;
    const sc = src.getContext('2d', { willReadFrequently: true });
    sc.drawImage(img, 0, 0, w, h);
    const d = sc.getImageData(0, 0, w, h).data;

    let transparent = false;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { transparent = true; break; }

    const m = new ImageData(w, h);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const a = transparent ? d[i + 3] : 255 - lum;
        m.data[i] = m.data[i + 1] = m.data[i + 2] = 255;
        m.data[i + 3] = a;
        if (a > 8) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    }
    if (x1 < 0) return null;   // nothing to paint with

    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const full = document.createElement('canvas');
    full.width = w; full.height = h;
    full.getContext('2d').putImageData(m, 0, 0);
    const crop = (from) => {
        const c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        c.getContext('2d').drawImage(from, x0, y0, cw, ch, 0, 0, cw, ch);
        return c;
    };
    return { name, mask: crop(full), image: crop(src), spacing: 0.25, custom: true };
}

_addCustomBrush(img, name, id, save = true) {
    const tip = this._makeTip(img, name);
    if (!tip) {
        if (save) alert('This image has nothing to paint with: it is empty or completely white.');
        return null;
    }
    tip.id = id || 'custom:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.brushTips.set(tip.id, tip);
    document.getElementById('customBrushGroup').appendChild(new Option(name, tip.id));
    if (save) {
        this._saveCustomBrushes();
        document.getElementById('brushtype').value = tip.id;
        const brushBtn = document.querySelector('[data-tool="brush"]');
        if (this.tool !== 'brush' && brushBtn) brushBtn.click();
    }
    this._updateBrushControls();
    return tip;
}

// Custom brushes survive a reload: their cropped images go into localStorage.
_saveCustomBrushes() {
    const list = [...this.brushTips.values()].filter(t => t.custom)
        .map(t => ({ id: t.id, name: t.name, src: t.image.toDataURL('image/png') }));
    try {
        localStorage.setItem('graphia.brushes', JSON.stringify(list));
    } catch (e) {
        alert('The brush works now, but there is no room to keep it after closing Graphia. Remove a custom brush or use a smaller image.');
    }
}

_loadCustomBrushes() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('graphia.brushes') || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) return;
    for (const b of list) {
        if (!b || typeof b.src !== 'string' || !b.src.startsWith('data:image/')) continue;
        const img = new Image();
        img.onload = () => this._addCustomBrush(img, String(b.name || 'Brush'), String(b.id), false);
        img.src = b.src;
    }
}

// Bundled fonts: free Google Fonts shipped with Graphia in fonts/ (no request to Google).
// fonts/fonts.js lists them; each font's data is a small .js file, fetched only when the
// font is first used (a .js file also loads when index.html is opened from disk,
// where Chrome refuses plain font files).
_loadBundledFontList() {
    this.bundledFonts = new Map();
    this.bundledFontLoads = new Map();
    const script = document.createElement('script');
    script.src = 'fonts/fonts.js';
    script.async = true;
    script.onload = () => {
        const list = Array.isArray(window.GRAPHIA_FONTS) ? window.GRAPHIA_FONTS : [];
        const selectEl = document.getElementById('fontFaces');
        const groups = new Map();
        for (const f of list) {
            this.bundledFonts.set(f.name, f);
            if (!groups.has(f.category)) {
                const g = document.createElement('optgroup');
                g.label = `Graphia fonts: ${f.category}`;
                g.dataset.bundled = '1';
                groups.set(f.category, g);
            }
            groups.get(f.category).appendChild(new Option(f.name, f.name));
        }
        // after a detected-fonts group if there is one, otherwise at the top
        const detected = selectEl.querySelector('optgroup[data-detected="1"]');
        const before = detected ? detected.nextSibling : selectEl.firstChild;
        for (const g of groups.values()) selectEl.insertBefore(g, before);
    };
    document.head.appendChild(script);
}

// Resolves once a bundled font can be drawn on a canvas; resolves at once for other fonts.
_loadBundledFont(name) {
    const f = this.bundledFonts && this.bundledFonts.get(name);
    if (!f) return Promise.resolve();
    if (this.bundledFontLoads.has(name)) return this.bundledFontLoads.get(name);
    const p = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'fonts/' + f.file;
        script.async = true;
        script.onload = () => {
            const b64 = window.GRAPHIA_FONT_DATA && window.GRAPHIA_FONT_DATA[name];
            if (!b64) { reject(new Error('font data missing')); return; }
            const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
            delete window.GRAPHIA_FONT_DATA[name];
            const face = new FontFace(name, bytes.buffer);
            face.load().then(loaded => { document.fonts.add(loaded); resolve(); }, reject);
        };
        script.onerror = () => reject(new Error('could not load fonts/' + f.file));
        document.head.appendChild(script);
    });
    p.catch(() => this.bundledFontLoads.delete(name)); // allow a retry later
    this.bundledFontLoads.set(name, p);
    return p;
}

// Art brushes: real paint stamps scanned from paper, kept in art-brushes.js as data
// URLs (data URLs keep the canvas exportable, even when index.html is opened
// from disk). The file is loaded after start-up; without it there is no Art group.
_loadArtBrushes() {
    const script = document.createElement('script');
    script.src = 'art-brushes.js';
    script.async = true;
    script.onload = () => {
        const list = Array.isArray(window.GRAPHIA_ART_BRUSHES) ? window.GRAPHIA_ART_BRUSHES : [];
        const loads = list.map(b => new Promise(resolve => {
            const img = new Image();
            img.onload = () => resolve({ b, img });
            img.onerror = () => resolve(null);
            img.src = b.src;
        }));
        // add them in the listed order, whichever image finishes decoding first
        Promise.all(loads).then(results => {
            const group = document.getElementById('artBrushGroup');
            for (const r of results) {
                if (!r) continue;
                const tip = this._makeTip(r.img, String(r.b.name));
                if (!tip) continue;
                Object.assign(tip, {
                    id: 'art:' + r.b.id, custom: false, art: true,
                    spacing: 0.45, rotate: 'random', scatter: 0.15, sizeJitter: 0.2,
                });
                this.brushTips.set(tip.id, tip);
                group.appendChild(new Option(tip.name, tip.id));
            }
            group.hidden = !group.children.length;
            delete window.GRAPHIA_ART_BRUSHES;   // the tips hold the images now
        });
    };
    script.onerror = () => script.remove();
    document.head.appendChild(script);
}

// The tip's shape for a brush of `size` pixels. Presets are drawn at the next
// power of two (128 ... 2048), so a big brush is never a blown-up small one.
_tipMask(tip, size) {
    if (!tip.preset) return tip.mask;
    let res = 128;
    while (res < size && res < 2048) res *= 2;
    let m = tip.masks.get(res);
    if (!m) {
        // keep memory in check: forget the drawn presets once they add up
        this._maskPixels = (this._maskPixels || 0) + res * res;
        if (this._maskPixels > 16e6) {
            this.brushTips.forEach(t => t.masks && t.masks.clear());
            this._maskPixels = res * res;
        }
        m = this._drawPresetTip(tip.preset, res);
        tip.masks.set(res, m);
    }
    return m;
}

// The tip in the given colour. Cached; big tips take a lot of memory, so the
// cache is emptied once it holds more than ~32 million pixels.
_tintedTip(tip, color, size) {
    const mask = this._tipMask(tip, size);
    const key = tip.id + '|' + mask.width + '|' + color;
    let c = this._tintCache.get(key);
    if (c) return c;
    this._tintPixels = this._tintPixels || 0;
    if (this._tintPixels > 32e6) { this._tintCache.clear(); this._tintPixels = 0; }
    c = document.createElement('canvas');
    c.width = mask.width; c.height = mask.height;
    this._tintPixels += c.width * c.height;
    const g = c.getContext('2d');
    g.drawImage(mask, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, c.width, c.height);
    this._tintCache.set(key, c);
    return c;
}

// Stamp dabs from `from` to `to`. `size` is the longest side of one dab.
// `_stampCarry` keeps the distance walked since the last dab, so the dabs are
// evenly spaced across pointer events; null means "dab right at `from`".
_stampLine(ctx, tip, from, to, size, color) {
    const useImage = (tip.custom || tip.art) && document.getElementById('brushImageColours').checked;
    // the resolution follows the chosen brush size, not the pen pressure, so it
    // does not switch mid-stroke
    const base = parseInt(document.getElementById('brushsize').value, 10) || size;
    const src = useImage ? tip.image : this._tintedTip(tip, color, base);
    const rnd = this._stampRng || Math.random;
    const step = Math.max(1, size * tip.spacing);
    const dx = to.x - from.x, dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    const dir = dist > 0 ? Math.atan2(dy, dx) : (this._stampDir || 0);
    if (dist > 0) this._stampDir = dir;

    const k = size / Math.max(src.width, src.height);
    const dab = (x, y) => {
        const s = k * (1 - (tip.sizeJitter || 0) * rnd());
        const w = src.width * s, h = src.height * s;
        let a = 0;
        if (tip.rotate === 'random') a = rnd() * Math.PI * 2;
        else if (tip.rotate === 'direction') a = dir;
        if (tip.scatter) {
            // push the dab sideways, across the stroke
            const off = (rnd() - 0.5) * 2 * tip.scatter * size;
            x += -Math.sin(dir) * off;
            y +=  Math.cos(dir) * off;
        }
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = tip.opacity || 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.translate(x, y);
        if (a) ctx.rotate(a);
        ctx.drawImage(src, -w / 2, -h / 2, w, h);
        ctx.restore();
    };

    let t;
    if (this._stampCarry == null) {
        dab(from.x, from.y);
        t = step;
    } else {
        t = step - this._stampCarry;
    }
    for (; dist > 0 && t <= dist; t += step) {
        dab(from.x + dx * t / dist, from.y + dy * t / dist);
    }
    this._stampCarry = dist - (t - step);
}

_addLayer(name, insertAtTop = false) {

    this._commitTransform();
    this.saveState();
    
    const w = this.mainCanvas.width;
    const h = this.mainCanvas.height;
    
const layer = new Layer(w, h, name || `Layer ${this.layers.length + 1}`);

// Insert at correct position
if (insertAtTop) {
    this.layers.unshift(layer);
    this.activeIdx = 0;
    } else {
        this.layers.push(layer);
        this.activeIdx = this.layers.length - 1;
    }
    
    this._refreshLayersPanel();
    return layer;
}

_deleteLayer(idx) {

    this._commitTransform();
    if (this.layers.length < 1) return;
    
    this.saveState();
    
    this.layers.splice(idx, 1);
    
    // Update active index
    if (idx < this.activeIdx) {
        this.activeIdx--;
        } else if (idx === this.activeIdx) {
            this.activeIdx = Math.min(this.activeIdx, this.layers.length - 1);
        }

        this._refreshLayersPanel();
        this._render();
    }
    
    _duplicateLayer(idx) {
    
        this._commitTransform();
        const original = this.layers[idx];
        this.saveState();
        
        const w = original.canvas.width;
        const h = original.canvas.height;
        
    const layer = new Layer(w, h, `${original.name} copy`);
    layer.ctx.drawImage(original.canvas, 0, 0);
    layer.x = original.x;
    layer.y = original.y;
    layer.rotation = original.rotation;
    layer.opacity = original.opacity;
    layer.blend = original.blend;
    
    this.layers.splice(idx + 1, 0, layer);
    this.activeIdx = idx + 1;

    this._refreshLayersPanel();
    this._render();
}

// "Up" moves a layer toward the top of the stack (rendered last / on top),
// which is the higher index in this.layers.
_moveLayerUp(idx) {
    this._commitTransform();
    if (idx < this.layers.length - 1) {
        this.saveState();
        const layer = this.layers[idx];
        this.layers.splice(idx, 1);
        this.layers.splice(idx + 1, 0, layer);
        this.activeIdx = idx + 1;
        this._refreshLayersPanel();
        this._render();
    }
}

// "Down" moves a layer toward the bottom of the stack (rendered first),
// which is the lower index in this.layers.
_moveLayerDown(idx) {
    this._commitTransform();
    if (idx > 0) {
        this.saveState();
        const layer = this.layers[idx];
        this.layers.splice(idx, 1);
        this.layers.splice(idx - 1, 0, layer);
        this.activeIdx = idx - 1;
        this._refreshLayersPanel();
        this._render();
    }
}

/* ------------ AUTOSAVE ------------
   The open documents (layers, names, opacity, blend modes) are kept in the
   browser's IndexedDB, a second or so after each change, and come back when
   Graphia is opened again. Nothing leaves the computer. Undo history is not
   kept. */

_idb() {
    if (!this._idbPromise) {
        this._idbPromise = new Promise((resolve, reject) => {
            if (!window.indexedDB) { reject(new Error('no IndexedDB')); return; }
            const req = indexedDB.open('graphia', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('state');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    return this._idbPromise;
}

async _idbRun(mode, fn) {
    const db = await this._idb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('state', mode);
        const req = fn(tx.objectStore('state'));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
    });
}

async _initAutosave() {
    // a pointer held down means an edit is in progress: wait with saving
    document.addEventListener('pointerdown', () => { this._pointerHeld = true; }, true);
    document.addEventListener('pointerup', () => { this._pointerHeld = false; }, true);
    document.addEventListener('pointercancel', () => { this._pointerHeld = false; }, true);
    // save right away when the tab is hidden or closed
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && this._autosaveTimer) this._autosave(true);
    });
    window.addEventListener('pagehide', () => { if (this._autosaveTimer) this._autosave(true); });

    try {
        await this._restoreSession();
    } catch (e) {
        console.warn('Graphia: could not restore the last session', e);
    }
    this._autosaveReady = true;
    this._scheduleAutosave();
}

_scheduleAutosave() {
    if (this._restoring) return;
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = setTimeout(() => this._autosave(), 1200);
}

async _autosave(now = false) {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = null;
    if (!this._autosaveReady) { this._scheduleAutosave(); return; }
    // not in the middle of a stroke, drag or rotation
    if (!now && (this.isDrawing || this.xform || this._pointerHeld)) { this._scheduleAutosave(); return; }
    if (this._autosaving) { this._autosaveAgain = true; return; }
    this._autosaving = true;
    try {
        this._saveActiveDocState();
        const png = c => new Promise(res => c.width && c.height ? c.toBlob(res, 'image/png') : res(null));
        const docs = [];
        for (const d of this.documents) {
            const layers = [];
            for (const l of d.layers) {
                layers.push({
                    name: l.name, visible: l.visible, opacity: l.opacity ?? 1, blend: l.blend || 'source-over',
                    x: l.x, y: l.y, rotation: l.rotation || 0,
                    w: l.canvas.width, h: l.canvas.height, png: await png(l.canvas)
                });
            }
            docs.push({ name: d.name, width: d.width, height: d.height, activeIdx: d.activeIdx, zoomLevel: d.zoomLevel, layers });
        }
        const session = { version: 1, savedAt: Date.now(), activeDocIdx: this.activeDocIdx, docCount: this.docCount, docs };
        await this._idbRun('readwrite', st => st.put(session, 'session'));
    } catch (e) {
        console.warn('Graphia: autosave failed', e);
        this._flash('Autosave failed: the browser may be out of storage space');
    } finally {
        this._autosaving = false;
        if (this._autosaveAgain) { this._autosaveAgain = false; this._scheduleAutosave(); }
    }
}

// Bring back the documents of the last session, unless something was already
// drawn in the meantime.
async _restoreSession() {
    const s = await this._idbRun('readonly', st => st.get('session'));
    if (!s || s.version !== 1 || !Array.isArray(s.docs) || !s.docs.length) return;
    if (this.documents.length !== 1 || this.undoStack.length > 0 || this.layers.length !== 1) return;

    const docs = [];
    for (const d of s.docs) {
        if (!d || !Array.isArray(d.layers)) continue;
        const layers = [];
        for (const L of d.layers) {
            const layer = new Layer(Math.max(1, L.w | 0), Math.max(1, L.h | 0), String(L.name || 'Layer'));
            layer.visible = L.visible !== false;
            layer.opacity = typeof L.opacity === 'number' ? L.opacity : 1;
            layer.blend = Graphia_BLEND_MODES.some(([v]) => v === L.blend) ? L.blend : 'source-over';
            layer.x = +L.x || 0;
            layer.y = +L.y || 0;
            layer.rotation = +L.rotation || 0;
            if (L.png) {
                const bmp = await createImageBitmap(L.png);
                layer.ctx.drawImage(bmp, 0, 0);
                bmp.close && bmp.close();
            }
            layers.push(layer);
        }
        if (!layers.length) continue;
        this.docCount++;
        docs.push({
            id: `doc${this.docCount}`, name: String(d.name || `Untitled-${this.docCount}`), layers,
            activeIdx: Math.min(Math.max(0, d.activeIdx | 0), layers.length - 1),
            undoStack: [], redoStack: [], zoomLevel: +d.zoomLevel || 1,
            width: Math.max(1, d.width | 0), height: Math.max(1, d.height | 0), selectedLayers: []
        });
    }
    if (!docs.length) return;
    // checked again: drawing may have started while the images were loading
    if (this.documents.length !== 1 || this.undoStack.length > 0 || this.layers.length !== 1) return;

    this._restoring = true;
    try {
        this.docCount = Math.max(this.docCount, s.docCount | 0);
        this.documents = docs;
        this.activeDocIdx = -1;   // nothing to save back into
        this._switchToDoc(Math.min(Math.max(0, s.activeDocIdx | 0), docs.length - 1));
    } finally {
        this._restoring = false;
    }
    this._flash('Your work from last time is back (autosave)');
}

_refreshLayersPanel() {
    this._scheduleAutosave();
    const list = document.getElementById('layersList');
    list.innerHTML = '';
    
    for (let idx = this.layers.length - 1; idx >= 0; idx--) {
    const layer = this.layers[idx];
    const item = document.createElement('div');
    item.className = 'layer-item';
    item.title = `Layer: ${layer.name}\nPosition: (${layer.x}, ${layer.y})`;
    item.dataset.idx = idx;

if (idx === this.activeIdx) {
    item.classList.add('active');
}
if (this.selectedLayers && this.selectedLayers.includes(idx)) {
    item.classList.add('selected');
}

item.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey) {
        const pos = this.selectedLayers.indexOf(idx);
        if (pos === -1) {
            this.selectedLayers.push(idx);
        } else {
            this.selectedLayers.splice(pos, 1);
        }
    } else {
        if (idx !== this.activeIdx) this._commitTransform();
        this.activeIdx = idx;
        this.selectedLayers = [];
    }
    this._refreshLayersPanel();
});

// Top row: visibility, thumbnail, name, delete
const topRow = document.createElement('div');
topRow.className = 'layer-item-row';

const svg = body => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const EYE = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
const EYE_OFF = EYE + '<path d="M3 3l18 18"/>';
const TRASH = '<path d="M4 6.5h16M9.5 6.5V4.5h5v2M6.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-13"/>';

// Visibility toggle
const visToggle = document.createElement('button');
visToggle.className = 'layer-icon-btn' + (layer.visible ? '' : ' off');
visToggle.title = layer.visible ? 'Hide layer' : 'Show layer';
visToggle.innerHTML = svg(layer.visible ? EYE : EYE_OFF);
visToggle.onmousedown = (e) => e.stopPropagation();
visToggle.onclick = (e) => {
    e.stopPropagation();
    this._commitTransform();
    layer.visible = !layer.visible;
    this._refreshLayersPanel();
    this._render();
};

// Thumbnail (drawn by _drawLayerThumbs)
const thumb = document.createElement('canvas');
thumb.className = 'layer-thumb';
thumb.width = 80;
thumb.height = 60;
thumb.dataset.idx = idx;

// Layer name
const nameSpan = document.createElement('span');
nameSpan.className = 'layer-name';
nameSpan.textContent = layer.name;

// Delete button
const deleteBtn = document.createElement('button');
deleteBtn.className = 'layer-icon-btn delete';
deleteBtn.title = 'Delete layer';
deleteBtn.innerHTML = svg(TRASH);
deleteBtn.onmousedown = (e) => e.stopPropagation();
deleteBtn.onclick = (e) => {
    e.stopPropagation();
    this._deleteLayer(idx);
};

topRow.appendChild(visToggle);
topRow.appendChild(thumb);
topRow.appendChild(nameSpan);
topRow.appendChild(deleteBtn);

// Opacity row (slider underneath)
const opacityRow = document.createElement('div');
opacityRow.className = 'layer-opacity-row';

const opacityLabel = document.createElement('span');
opacityLabel.className = 'layer-opacity-value';
const pct = Math.round((layer.opacity ?? 1) * 100);
opacityLabel.textContent = `${pct}%`;

const opacitySlider = document.createElement('input');
opacitySlider.type = 'range';
opacitySlider.className = 'layer-opacity-slider';
opacitySlider.min = 0;
opacitySlider.max = 100;
opacitySlider.value = pct;
opacitySlider.title = 'Layer opacity';
opacitySlider.onmousedown = (e) => e.stopPropagation();
opacitySlider.onpointerdown = () => this.saveState();   // one undo step per drag
opacitySlider.oninput = (e) => {
    layer.opacity = parseInt(e.target.value, 10) / 100;
    opacityLabel.textContent = `${e.target.value}%`;
    this._render();
    this._scheduleAutosave();
};

// Blend mode: how this layer mixes with the layers below it
const blendSel = document.createElement('select');
blendSel.className = 'layer-blend';
blendSel.title = 'Blend mode: how this layer mixes with the layers below';
for (const [value, label] of Graphia_BLEND_MODES) blendSel.appendChild(new Option(label, value));
blendSel.value = layer.blend || 'source-over';
blendSel.onmousedown = (e) => e.stopPropagation();
blendSel.onclick = (e) => e.stopPropagation();
blendSel.onchange = (e) => {
    this.saveState();
    layer.blend = e.target.value;
    this._render();
};

opacityRow.appendChild(blendSel);
opacityRow.appendChild(opacitySlider);
opacityRow.appendChild(opacityLabel);

item.appendChild(topRow);
item.appendChild(opacityRow);
list.appendChild(item);
}
this._drawLayerThumbs();
}

_bindLayerEvents() {
    // Drag a layer row onto another row to move it there.
    const list = document.getElementById('layersList');
    let dragIdx = -1, dragItem = null, startY = 0, target = null;

    const rowAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return el ? el.closest('#layersList .layer-item') : null;
    };
    const clearTarget = () => { if (target) target.classList.remove('drop-target'); target = null; };
    const end = () => {
        if (dragItem) dragItem.classList.remove('dragging');
        clearTarget();
        dragIdx = -1;
        dragItem = null;
    };

    list.addEventListener('mousedown', e => {
        if (e.button !== 0 || e.target.closest('input, button')) return;
        const item = e.target.closest('.layer-item');
        if (!item) return;
        dragIdx = parseInt(item.dataset.idx, 10);
        dragItem = item;
        startY = e.clientY;
    });

    document.addEventListener('mousemove', e => {
        if (dragIdx === -1) return;
        if (Math.abs(e.clientY - startY) < 6) return;
        dragItem.classList.add('dragging');
        const row = rowAt(e.clientX, e.clientY);
        if (row !== target) {
            clearTarget();
            if (row && row !== dragItem) { target = row; target.classList.add('drop-target'); }
        }
    });

    document.addEventListener('mouseup', () => {
        if (dragIdx === -1) return;
        const from = dragIdx;
        const to = target ? parseInt(target.dataset.idx, 10) : -1;
        end();
        if (to >= 0 && to !== from) {
            this._moveLayerTo(from, to);
        }
    });
}

_moveLayerTo(fromIdx, toIdx) {

    this._commitTransform();
    this.saveState();
    const layer = this.layers[fromIdx];
    this.layers.splice(fromIdx, 1);
    this.layers.splice(toIdx, 0, layer);
    this.activeIdx = toIdx;
    this._refreshLayersPanel();
    this._render();
}


_render() {
    // Clear main canvas
    this.mainCtx.clearRect(0, 0, this.mainCanvas.width, this.mainCanvas.height);
    
    // Zoom is applied to the whole canvas element via CSS (see _applyZoomStyle),
    // so the canvas content is always rendered at 1:1 here.
    this._applyZoomStyle();
    this.mainCtx.save();

    // Draw all visible layers in correct order (bottom to top)
    for (let i = 0; i < this.layers.length; i++) {
        const layer = this.layers[i];
        
        if (layer.visible) {
            this._drawLayer(this.mainCtx, layer);

            // A brush stroke in progress is shown on top of its layer
            if (this._stroke && this._stroke.layer === layer) {
                this._drawLayer(this.mainCtx, layer, this._stroke.canvas, this._stroke.opacity);
            }

            // A piece being rotated is drawn with its own layer
            if (this.xform && this.xform.layer === layer) {
                this.mainCtx.save();
                this.mainCtx.globalAlpha = (layer.opacity ?? 1);
                this.mainCtx.globalCompositeOperation = layer.blend || 'source-over';
                this._drawTransformPiece(this.mainCtx);
                this.mainCtx.restore();
            }
        }

    }
    
    // Preview (right panel): the layers on a light checkerboard, which shows
    // transparent areas.
    this._renderThumbnail();
    this._scheduleLayerThumbs();

    // While rotating, show the rotation box instead of the selection
    const showSel = !this.xform;
    if (this.xform) this._drawTransformBox(this.mainCtx);

    // Draw selection rectangle
    if (showSel && this.sel && this.sel.w > 0 && this.sel.h > 0) {
        this._ants(this.mainCtx, c => c.rect(this.sel.x, this.sel.y, this.sel.w, this.sel.h));
    }
    
    // Draw circle selection
    if (showSel && this.selCircle && (this.selCircle.rx > 0 || this.selCircle.ry > 0)) {
        const { cx, cy, rx, ry } = this.selCircle;
        this._ants(this.mainCtx, c => c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2));
    }
    
    // Draw polygon selection (closed, or in progress with a rubber-band line to the cursor)
    if (showSel && this.selPoly && this.selPoly.points.length) {
        const pts = this.selPoly.points;
        const ctx = this.mainCtx;
        this._ants(ctx, c => {
            c.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
            if (this.selPoly.closed) {
                c.closePath();
            } else if (this.selPolyCursor) {
                c.lineTo(this.selPolyCursor.x, this.selPolyCursor.y);
            }
        });
        if (!this.selPoly.closed) {
            // Mark the start point: click it to close the polygon
            ctx.save();
            const r = 4 / this.zoomLevel;
            ctx.lineWidth = 1 / this.zoomLevel;
            ctx.fillStyle = '#fff';
            ctx.strokeStyle = '#000';
            ctx.fillRect(pts[0].x - r, pts[0].y - r, r * 2, r * 2);
            ctx.strokeRect(pts[0].x - r, pts[0].y - r, r * 2, r * 2);
            ctx.restore();
        }
    }

    // Draw selection outline if active
    if (showSel && this.currentSelection) {
        this._drawSelectionOutline(this.currentSelection, this.activeLayer);
    }

    // Inverted selection: also outline the canvas border, since everything
    // outside the shape (up to the canvas edge) is now selected.
    if (showSel && this.selInverted && this._hasSelection()) {
        const inset = 1 / this.zoomLevel;
        const W = this.mainCanvas.width, H = this.mainCanvas.height;
        this._ants(this.mainCtx, c => c.rect(inset, inset, W - inset * 2, H - inset * 2));
    }

    this.mainCtx.restore();
    this._updateStatus();
}

// Selection outline that shows on any background: a white line with
// black dashes on top ("marching ants"). pathFn adds the path to ctx.
_ants(ctx, pathFn, dashed = true) {
    const z = this.zoomLevel || 1;
    ctx.save();
    ctx.beginPath();
    pathFn(ctx);
    ctx.lineWidth = 1.25 / z;
    ctx.setLineDash([]);
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.strokeStyle = '#000';
    if (dashed) ctx.setLineDash([4 / z, 4 / z]);
    ctx.stroke();
    ctx.restore();
}

_checkerPattern(ctx, size) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = size * 2;
    const t = tile.getContext('2d');
    t.fillStyle = '#fff';
    t.fillRect(0, 0, size * 2, size * 2);
    t.fillStyle = '#e3e3e3';
    t.fillRect(0, 0, size, size);
    t.fillRect(size, size, size, size);
    return ctx.createPattern(tile, 'repeat');
}

// Draw one layer the way it shows on the canvas: position, rotation, opacity
// and blend mode. `img` replaces the layer's pixels (used for a stroke in
// progress), `alpha` multiplies the layer opacity.
_drawLayer(ctx, layer, img = layer.canvas, alpha = 1) {
    ctx.save();
    ctx.translate(layer.x, layer.y);
    if (layer.rotation) ctx.rotate(layer.rotation);
    ctx.globalAlpha = (layer.opacity ?? 1) * alpha;
    ctx.globalCompositeOperation = layer.blend || 'source-over';
    ctx.drawImage(img, 0, 0);
    ctx.restore();
}

// Eyedropper: take the colour of the image (all visible layers) at x, y.
// Transparent spots are skipped.
_pickColor(x, y) {
    if (x < 0 || y < 0 || x >= this.mainCanvas.width || y >= this.mainCanvas.height) return false;
    if (!this._pickCanvas) {
        this._pickCanvas = document.createElement('canvas');
        this._pickCanvas.width = this._pickCanvas.height = 1;
    }
    const g = this._pickCanvas.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, 1, 1);
    g.save();
    g.translate(-Math.floor(x), -Math.floor(y));
    this._drawLayers(g);
    g.restore();
    const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data;
    if (!a) return false;
    const hex = '#' + [r, gr, b].map(v => v.toString(16).padStart(2, '0')).join('');
    const picker = document.getElementById('colorPicker');
    picker.value = hex;
    this.color = hex;
    this._flash(`Colour ${hex}`);
    return true;
}

// A short message in the status bar.
_flash(text) {
    const el = document.getElementById('statusMsg');
    if (!el) return;
    el.textContent = text;
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => { el.textContent = ''; }, 4000);
}

// All visible layers, bottom to top.
_drawLayers(ctx, layers = this.layers) {
    for (const l of layers) if (l.visible) this._drawLayer(ctx, l);
}

// The finished image (layers only, no selection outline), as a new canvas.
_flatCanvas() {
    const c = document.createElement('canvas');
    c.width = this.mainCanvas.width;
    c.height = this.mainCanvas.height;
    this._drawLayers(c.getContext('2d'));
    return c;
}

_renderThumbnail() {
    const tc = this.thumbCtx, tw = this.thumbCanvas.width, th = this.thumbCanvas.height;
    if (!tw || !th) return;
    if (!this._thumbPattern) this._thumbPattern = this._checkerPattern(tc, 12);
    tc.clearRect(0, 0, tw, th);
    tc.fillStyle = this._thumbPattern;
    tc.fillRect(0, 0, tw, th);
    tc.drawImage(this.mainCanvas, 0, 0, this.mainCanvas.width, this.mainCanvas.height, 0, 0, tw, th);
}

// Layer thumbnails in the layers panel, redrawn at most a few times a second.
_scheduleLayerThumbs() {
    if (this._layerThumbTimer) return;
    this._layerThumbTimer = setTimeout(() => {
        this._layerThumbTimer = null;
        this._drawLayerThumbs();
    }, 200);
}

_drawLayerThumbs() {
    document.querySelectorAll('#layersList .layer-thumb').forEach(cv => {
        const layer = this.layers[+cv.dataset.idx];
        if (!layer) return;
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, cv.width, cv.height);
        // Show the layer as it sits on the canvas
        const W = this.mainCanvas.width, H = this.mainCanvas.height;
        const k = Math.min(cv.width / W, cv.height / H);
        const ox = (cv.width - W * k) / 2, oy = (cv.height - H * k) / 2;
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, W * k, H * k);
        ctx.clip();
        ctx.drawImage(layer.canvas, ox + layer.x * k, oy + layer.y * k, layer.canvas.width * k, layer.canvas.height * k);
        ctx.restore();
    });
}

// Show only the top-bar options that belong to the active tool.
_showToolOptions() {
    document.querySelectorAll('.tool-options').forEach(g => {
        g.hidden = !g.dataset.tools.split(' ').includes(this.tool);
    });
}

_drawSelectionOutline(selection, layer) {
    if (selection.pixels && selection.pixels.length) {
        this._ants(this.mainCtx, c => this._drawPixelOutline(c, selection.pixels, layer));
    } else {
        // Fallback for rectangular selections (e.g. marquee tool)
        this._ants(this.mainCtx, c => c.rect(selection.x, selection.y, selection.width, selection.height));
    }
}

_drawPixelOutline(ctx, pixels, layer) {
    const pixelSet = new Set(pixels);

    pixelSet.forEach(pixel => {
        const [x, y] = pixel.split(',').map(Number);
        const canvasX = layer.x + x;
        const canvasY = layer.y + y;

        if (!pixelSet.has(`${x},${y - 1}`)) {
            ctx.moveTo(canvasX, canvasY);
            ctx.lineTo(canvasX + 1, canvasY);
        }
        if (!pixelSet.has(`${x},${y + 1}`)) {
            ctx.moveTo(canvasX, canvasY + 1);
            ctx.lineTo(canvasX + 1, canvasY + 1);
        }
        if (!pixelSet.has(`${x - 1},${y}`)) {
            ctx.moveTo(canvasX, canvasY);
            ctx.lineTo(canvasX, canvasY + 1);
        }
        if (!pixelSet.has(`${x + 1},${y}`)) {
            ctx.moveTo(canvasX + 1, canvasY);
            ctx.lineTo(canvasX + 1, canvasY + 1);
        }
    });


}
_resizeCanvas(w, h, percent = null) {
    this._commitTransform();

    this.saveState();

    if(percent) {
        // Resize main canvas in percentages
        this._resizecanvasPercent(this.mainCanvas, percent);
    } else {
        // Resize main canvas
        this.mainCanvas.width = w;
        this.mainCanvas.height = h;
    }

    // Calculate proportional thumbnail dimensions
    const cw = this.mainCanvas.width;
    const ch = this.mainCanvas.height;
    const maxThumbWidth = 600; // Your desired max thumbnail width
    const ratio = cw / ch;
    const thumbWidth = Math.min(maxThumbWidth, cw);
    const thumbHeight = Math.floor(thumbWidth / ratio); 

    // Update thumbnail dimensions
    this.thumbCanvas.width = thumbWidth;
    this.thumbCanvas.height = thumbHeight;
    this._render();
    // Resize all layers
    if (percent) {
        this.layers.forEach(l => this._resizeLayerPercent(l, percent));
        } else {
        this.layers.forEach(l => this._resizeLayer(l, cw, ch));
    }

    document.getElementById('statusSize').textContent = `Canvas: ${cw} × ${ch}`;
    document.getElementById('inputW').value = this.mainCanvas.width;
    document.getElementById('inputH').value = this.mainCanvas.height;

    this._refreshLayersPanel();
    this._render();
}


_floodFill(layer, px, py, color, tolerance = 30) {
    const layerIndex = this.layers.indexOf(layer);
    if (layerIndex === -1) {
        console.error('Flood fill: Invalid layer');
        return;
    }

    this.saveState();

    const ctx = layer.ctx;
    const W = layer.canvas.width;
    const H = layer.canvas.height;

    px = Math.max(0, Math.min(W - 1, px));
    py = Math.max(0, Math.min(H - 1, py));

    const idata = ctx.getImageData(0, 0, W, H);
    const data = idata.data;

    const hex2rgb = h => {
        const v = parseInt(h.replace('#',''), 16);
        return [(v>>16)&255, (v>>8)&255, v&255];
    };
    const [fr, fg, fb] = hex2rgb(color);
    const fa = 255;

    const idx = (py * W + px) * 4;
    const tr = data[idx], tg = data[idx+1], tb = data[idx+2], ta = data[idx+3];

    if (tr === fr && tg === fg && tb === fb && ta === fa) return;

    // Tolerance-based match instead of strict equality
    const match = i => {
        return Math.abs(data[i]   - tr) <= tolerance &&
               Math.abs(data[i+1] - tg) <= tolerance &&
               Math.abs(data[i+2] - tb) <= tolerance &&
               Math.abs(data[i+3] - ta) <= tolerance;
    };

    const paint = i => {
        data[i] = fr;
        data[i+1] = fg;
        data[i+2] = fb;
        data[i+3] = fa;
    };

    const stack = [idx];
    const seen = new Uint8Array(W * H);
    seen[idx/4] = 1;

    while (stack.length) {
        const ci = stack.pop();
        paint(ci);
        const pos = ci / 4;
        const cx = pos % W | 0;
        const cy = pos / W | 0;

        const neighbors = [
            cx > 0   ? [cx-1, cy] : null,
            cx < W-1 ? [cx+1, cy] : null,
            cy > 0   ? [cx, cy-1] : null,
            cy < H-1 ? [cx, cy+1] : null
        ];

        for (const n of neighbors) {
            if (!n) continue;
            const ni = n[1] * W + n[0];
            if (seen[ni]) continue;
            seen[ni] = 1;
            const pi = ni * 4;
            if (match(pi)) stack.push(pi);
        }
    }

    ctx.putImageData(idata, 0, 0);
    this.sel = null;
    this.selCircle = null;
    this._deselect()
}

_handleFill(x, y) {
    const l = this.activeLayer;
    if (!l) return;

    if (this._hasSelection()) {
        // Fill within the selection (any shape, inverted or not)
        this._fillSelection(l, this.color);
        this._render();
    } else {
        // Flood fill at click position
        this._floodFill(l, x - l.x, y - l.y, this.color);
    }
}

        _normalizeRect(x1,y1,x2,y2) {
        return { x: Math.min(x1,x2), y: Math.min(y1,y2), w: Math.abs(x2-x1), h: Math.abs(y2-y1) };
    }
    
    // Selection helpers -------------------------------------------
    // Every selection type (rectangle, ellipse, polygon, magic wand, and
    // their inverse) is turned into one canvas-sized alpha mask, so copy,
    // cut and fill work the same way for all of them.

    _clearSelection() {
        this.sel = null;
        this.selCircle = null;
        this.selPoly = null;
        this.selPolyCursor = null;
        this.selInverted = false;
        this.currentSelection = null;
        this.magicWandSelection = null;
    }

    _hasSelection() {
        return !!(
            (this.sel && this.sel.w > 0 && this.sel.h > 0) ||
            (this.selCircle && this.selCircle.rx > 0 && this.selCircle.ry > 0) ||
            (this.selPoly && this.selPoly.closed && this.selPoly.points.length >= 3) ||
            (this.magicWandSelection && this.magicWandSelection.pixels && this.magicWandSelection.pixels.length)
        );
    }

    // Adds the current shape selection (world coordinates) as a path on ctx.
    _selectionPath(ctx) {
        if (this.selPoly && this.selPoly.closed && this.selPoly.points.length >= 3) {
            const pts = this.selPoly.points;
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
            ctx.closePath();
        } else if (this.selCircle && this.selCircle.rx > 0 && this.selCircle.ry > 0) {
            const { cx, cy, rx, ry } = this.selCircle;
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        } else if (this.sel && this.sel.w > 0 && this.sel.h > 0) {
            ctx.rect(this.sel.x, this.sel.y, this.sel.w, this.sel.h);
        }
    }

    _hasShapeSelection() {
        return !!(
            (this.sel && this.sel.w > 0 && this.sel.h > 0) ||
            (this.selCircle && this.selCircle.rx > 0 && this.selCircle.ry > 0) ||
            (this.selPoly && this.selPoly.closed && this.selPoly.points.length >= 3)
        );
    }

    // Canvas-sized mask: opaque where selected, transparent elsewhere.
    _selectionMask() {
        if (!this._hasSelection()) return null;
        const W = this.mainCanvas.width, H = this.mainCanvas.height;
        const mask = document.createElement('canvas');
        mask.width = W;
        mask.height = H;
        const c = mask.getContext('2d');

        if (this._hasShapeSelection()) {
            c.fillStyle = '#000';
            c.beginPath();
            this._selectionPath(c);
            c.fill();
        } else {
            // Magic wand pixels are in layer coordinates; shift them to world coordinates.
            const wand = this.magicWandSelection;
            const ox = wand.x - wand.layerX, oy = wand.y - wand.layerY;
            const img = c.createImageData(W, H);
            const d = img.data;
            for (const key of wand.pixels) {
                const comma = key.indexOf(',');
                const wx = +key.slice(0, comma) + ox;
                const wy = +key.slice(comma + 1) + oy;
                if (wx < 0 || wy < 0 || wx >= W || wy >= H) continue;
                d[(wy * W + wx) * 4 + 3] = 255;
            }
            c.putImageData(img, 0, 0);
        }

        if (this.selInverted) {
            c.globalCompositeOperation = 'xor';
            c.fillStyle = '#000';
            c.fillRect(0, 0, W, H);
        }
        return mask;
    }

    // Bounding box of the selection in world coordinates, clipped to the canvas.
    _selectionBounds() {
        if (!this._hasSelection()) return null;
        const W = this.mainCanvas.width, H = this.mainCanvas.height;
        let x1, y1, x2, y2;
        if (this.selInverted) {
            x1 = 0; y1 = 0; x2 = W; y2 = H;
        } else if (this.selPoly && this.selPoly.closed && this.selPoly.points.length >= 3) {
            const xs = this.selPoly.points.map(p => p.x), ys = this.selPoly.points.map(p => p.y);
            x1 = Math.min(...xs); y1 = Math.min(...ys); x2 = Math.max(...xs); y2 = Math.max(...ys);
        } else if (this.selCircle && this.selCircle.rx > 0 && this.selCircle.ry > 0) {
            const { cx, cy, rx, ry } = this.selCircle;
            x1 = cx - rx; y1 = cy - ry; x2 = cx + rx; y2 = cy + ry;
        } else if (this.sel && this.sel.w > 0 && this.sel.h > 0) {
            x1 = this.sel.x; y1 = this.sel.y; x2 = this.sel.x + this.sel.w; y2 = this.sel.y + this.sel.h;
        } else {
            const w = this.magicWandSelection;
            x1 = w.x; y1 = w.y; x2 = w.x + w.width + 1; y2 = w.y + w.height + 1;
        }
        x1 = Math.max(0, Math.floor(x1)); y1 = Math.max(0, Math.floor(y1));
        x2 = Math.min(W, Math.ceil(x2));  y2 = Math.min(H, Math.ceil(y2));
        if (x2 <= x1 || y2 <= y1) return null;
        return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }

    // Clip path for the selection in a layer's own coordinates, for use with
    // ctx.clip(). Returns null when there is no selection.
    _selectionClipPath(l) {
        if (!l || !this._hasSelection()) return null;
        const path = new Path2D();
        if (this._hasShapeSelection()) {
            const world = new Path2D();
            this._selectionPath(world);
            path.addPath(world, new DOMMatrix().translate(-l.x, -l.y));
        } else {
            // Magic wand: pixels are already in layer coordinates; add one rect per horizontal run.
            const w = this.magicWandSelection;
            const bw = w.width + 1, bh = w.height + 1;
            const grid = new Uint8Array(bw * bh);
            for (const key of w.pixels) {
                const comma = key.indexOf(',');
                const gx = +key.slice(0, comma) - w.layerX, gy = +key.slice(comma + 1) - w.layerY;
                if (gx >= 0 && gy >= 0 && gx < bw && gy < bh) grid[gy * bw + gx] = 1;
            }
            for (let gy = 0; gy < bh; gy++) {
                let gx = 0;
                while (gx < bw) {
                    if (!grid[gy * bw + gx]) { gx++; continue; }
                    const start = gx;
                    while (gx < bw && grid[gy * bw + gx]) gx++;
                    path.rect(w.layerX + start, w.layerY + gy, gx - start, 1);
                }
            }
        }
        if (this.selInverted) {
            // Whole canvas minus the shape
            path.rect(-l.x, -l.y, this.mainCanvas.width, this.mainCanvas.height);
            return { path, rule: 'evenodd' };
        }
        return { path, rule: 'nonzero' };
    }

    // Start clipping a layer's drawing to the selection (brush strokes, eraser).
    _beginSelectionClip(l) {
        this._endSelectionClip();
        const clip = this._selectionClipPath(l);
        if (!clip) return;
        l.ctx.save();
        l.ctx.clip(clip.path, clip.rule);
        this._clippedCtx = l.ctx;
    }

    _endSelectionClip() {
        if (this._clippedCtx) {
            this._clippedCtx.restore();
            this._clippedCtx = null;
        }
    }

    // Keep an operation's result only inside the selection: outside it, the layer
    // goes back to `before` (a copy of the layer canvas taken before the operation).
    _restrictToSelection(l, before) {
        const mask = this._selectionMask();
        if (!mask || !before) return;
        // Operations that resize the layer can't be masked pixel-for-pixel.
        if (before.width !== l.canvas.width || before.height !== l.canvas.height) return;
        const after = document.createElement('canvas');
        after.width = l.canvas.width;
        after.height = l.canvas.height;
        const ac = after.getContext('2d');
        ac.drawImage(l.canvas, 0, 0);
        ac.globalCompositeOperation = 'destination-in';
        ac.drawImage(mask, -l.x, -l.y);

        const ctx = l.ctx;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(before, 0, 0);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.drawImage(mask, -l.x, -l.y);
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(after, 0, 0);
        ctx.restore();
    }

    _invertSelection() {
        if (!this._hasSelection()) return;
        this.selInverted = !this.selInverted;
        this._render();
    }

    // Fill the selected area of a layer with a color.
    _fillSelection(l, color) {
        const mask = this._selectionMask();
        if (!l || !mask) return false;
        this._ensureLayerFlattened(l);
        const tmp = document.createElement('canvas');
        tmp.width = l.canvas.width;
        tmp.height = l.canvas.height;
        const tc = tmp.getContext('2d');
        tc.fillStyle = color;
        tc.fillRect(0, 0, tmp.width, tmp.height);
        tc.globalCompositeOperation = 'destination-in';
        tc.drawImage(mask, -l.x, -l.y);
        l.ctx.drawImage(tmp, 0, 0);
        return true;
    }

    // The active layer's pixels inside the selection, cropped to its bounds.
    // Returns { canvas, bounds } or null.
    _selectionImage() {
        this._commitTransform();
        const l = this.activeLayer;
        if (!l || !this._hasSelection()) return null;

        this._ensureLayerFlattened(l);
        const mask = this._selectionMask();
        const b = this._selectionBounds();
        if (!mask || !b) return null;

        const tmp = document.createElement('canvas');
        tmp.width = b.w;
        tmp.height = b.h;
        const tc = tmp.getContext('2d');
        tc.drawImage(l.canvas, l.x - b.x, l.y - b.y);
        tc.globalCompositeOperation = 'destination-in';
        tc.drawImage(mask, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
        return { canvas: tmp, bounds: b };
    }

    _copySelection() {

        // Copy whole layers if any are multi-selected in the layers panel
        if (this.selectedLayers && this.selectedLayers.length) {
            this.clipboard = {
                type: 'layers',
                layers: this.selectedLayers.map(idx => {
                    const layer = this.layers[idx];
                    return {
                        canvas: layer.canvas,
                        x: layer.x,
                        y: layer.y,
                        rotation: layer.rotation,
                        name: layer.name
                    };
                })
            };
        }

        const piece = this._selectionImage();
        if (!piece) return;
        const { canvas: tmp, bounds: b } = piece;

        // Pasting puts the piece back exactly where it was copied from.
        this.clipboard = {
            type: 'canvas',
            canvas: tmp,
            x: b.x,
            y: b.y,
            worldX: b.x,
            worldY: b.y
        };
    }

_saveSelectionAsImage() {

    this._render();

    const piece = this._selectionImage();
    if (!piece) {
        alert('Nothing selected!');
        return;
    }

    let quality = parseFloat(document.getElementById('qualitySliderSelection').value) / 100;
    let imageType = document.getElementById('imageTypeSelection').value;
    const canvas = piece.canvas;

    this._deselect();

    this._downloadCanvas(canvas, imageType, quality, 'selection', () => this._closeSaveSelectionModal());
}


_pasteClipboard() {
    if (!this.clipboard) return;

    // Where the contents go: where they were copied from, unless that does
    // not fit this canvas (another or a new document): then top-left.
    const cb = this._clipboardBounds();
    const W = this.mainCanvas.width, H = this.mainCanvas.height;
    const fits = cb && cb.x >= 0 && cb.y >= 0 && cb.x + cb.w <= W && cb.y + cb.h <= H;
    const shiftX = (fits || !cb) ? 0 : -cb.x, shiftY = (fits || !cb) ? 0 : -cb.y;

    if (this.clipboard.type === 'layers') {
        // Copied layers land slightly offset so the copy is visible, unless
        // they had to be moved into this canvas.
        const offset = fits ? 20 : 0;
        const pastedIndices = [];
        this.clipboard.layers.forEach(copied => {
            const nl = this._addLayer(`${copied.name} copy`);
            nl.canvas.width = copied.canvas.width;
            nl.canvas.height = copied.canvas.height;
            nl.ctx = nl.canvas.getContext('2d');
            nl.ctx.drawImage(copied.canvas, 0, 0);
            nl.x = copied.x + offset + shiftX;
            nl.y = copied.y + offset + shiftY;
            nl.rotation = copied.rotation;
            pastedIndices.push(this.layers.length - 1);
        });
        this.selectedLayers = pastedIndices;
        this._refreshLayersPanel();
        this._render();
        return;
    }

    this.saveState();
    const nl = this._addLayer('Pasted');

    if (this.clipboard.type === 'canvas') {
        nl.canvas.width  = this.clipboard.canvas.width;
        nl.canvas.height = this.clipboard.canvas.height;
        nl.ctx = nl.canvas.getContext('2d');
        nl.ctx.drawImage(this.clipboard.canvas, 0, 0);
        // position the layer where it was copied from (or top-left, see above)
        nl.x = this.clipboard.worldX + shiftX;
        nl.y = this.clipboard.worldY + shiftY;
    } else {
        nl.canvas.width  = this.clipboard.w;
        nl.canvas.height = this.clipboard.h;
        nl.ctx = nl.canvas.getContext('2d');
        nl.ctx.putImageData(this.clipboard.data, 0, 0);
        nl.x = this.clipboard.worldX + shiftX;
        nl.y = this.clipboard.worldY + shiftY;
    }
    this._render();
}

    _deselect() {
        if(this.tool != 'fill' || this.tool != 'select') {
            this._clearSelection();
            this._render();
        }
    }
    
_cutSelection() {
    const l = this.activeLayer;
    if (!l || !this._hasSelection()) return;

    // Cut = copy to clipboard, then clear the selected pixels.
    this._copySelection();
    this.saveState();
    this._ensureLayerFlattened(l);
    const mask = this._selectionMask();
    l.ctx.save();
    l.ctx.globalCompositeOperation = 'destination-out';
    l.ctx.drawImage(mask, -l.x, -l.y);
    l.ctx.restore();

    this._clearSelection();
    this._render();
}

    _mergeLayers() {

        this._commitTransform();
        this.saveState();
        this._render();
        const w = this.mainCanvas.width;
        const h = this.mainCanvas.height;
        const merged = new Layer(w, h, 'Merged');
        this._drawLayers(merged.ctx);
        this.layers    = [merged];
        this.activeIdx = 0;
        this._refreshLayersPanel();
        
    }
   
// Rotate tool (Photoshop-style) ---------------------------------
// Pressing on the canvas with the rotate tool lifts the selected pixels
// (or the whole active layer when nothing is selected) into a floating
// piece. Dragging outside its box rotates it around its centre (Shift snaps
// to 15°); dragging inside the box moves it. A whole layer only rotates
// (it usually fills the canvas; middle-drag moves layers). Enter or
// double-click applies it and clears the selection, Esc cancels.
// Switching tools, layers or documents, saving, or any other edit also
// applies it.

_beginTransform() {
    const l = this.activeLayer;
    if (!l || !l.visible) return false;
    this._ensureLayerFlattened(l);

    const hasSel = this._hasSelection();
    let piece, ox, oy;

    if (hasSel) {
        const img = this._selectionImage();
        if (!img) return false;
        piece = img.canvas;
        ox = img.bounds.x;
        oy = img.bounds.y;
    } else {
        piece = document.createElement('canvas');
        piece.width = l.canvas.width;
        piece.height = l.canvas.height;
        piece.getContext('2d').drawImage(l.canvas, 0, 0);
        ox = l.x;
        oy = l.y;
    }

    this.saveState();

    // Copy of the layer for Esc, then cut the piece out of the layer.
    const before = document.createElement('canvas');
    before.width = l.canvas.width;
    before.height = l.canvas.height;
    before.getContext('2d').drawImage(l.canvas, 0, 0);

    if (hasSel) {
        const mask = this._selectionMask();
        l.ctx.save();
        l.ctx.setTransform(1, 0, 0, 1, 0, 0);
        l.ctx.globalCompositeOperation = 'destination-out';
        l.ctx.drawImage(mask, -l.x, -l.y);
        l.ctx.restore();
    } else {
        l.ctx.save();
        l.ctx.setTransform(1, 0, 0, 1, 0, 0);
        l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
        l.ctx.restore();
    }

    this.xform = {
        layer: l, piece, ox, oy, before,
        whole: !hasSel,
        // An inverted selection covers (almost) the whole canvas, like a whole layer.
        canMove: hasSel && !this.selInverted,
        mode: null,
        layerX: l.x, layerY: l.y,
        cx: ox + piece.width / 2,
        cy: oy + piece.height / 2,
        cx0: ox + piece.width / 2,
        cy0: oy + piece.height / 2,
        keepSelection: false,
        angle: 0,
        dragging: false, grabAngle: 0, angleAtGrab: 0
    };
    return true;
}

_transformPointerDown(e, x, y) {
    if (!this.xform && !this._beginTransform()) return;
    const t = this.xform;
    t.dragging = true;
    if (t.canMove && this._insideTransformBox(x, y)) {
        t.mode = 'move';
        t.grabX = x; t.grabY = y;
        t.oxAtGrab = t.ox; t.oyAtGrab = t.oy;
        t.cxAtGrab = t.cx; t.cyAtGrab = t.cy;
        this.mainCanvas.style.cursor = 'move';
    } else {
        t.mode = 'rotate';
        t.grabAngle = Math.atan2(y - t.cy, x - t.cx);
        t.angleAtGrab = t.angle;
        this.mainCanvas.style.cursor = 'grabbing';
    }
    this.mainCanvas.setPointerCapture(e.pointerId);
    this._render();
}

// Is a canvas point inside the (rotated) box of the floating piece?
_insideTransformBox(x, y) {
    const t = this.xform;
    if (!t) return false;
    const cos = Math.cos(-t.angle), sin = Math.sin(-t.angle);
    const dx = x - t.cx, dy = y - t.cy;
    const ux = t.cx + dx * cos - dy * sin;
    const uy = t.cy + dx * sin + dy * cos;
    return ux >= t.ox && ux <= t.ox + t.piece.width && uy >= t.oy && uy <= t.oy + t.piece.height;
}

// Cursor for the rotate tool when hovering: move inside the box, rotate outside.
_transformHoverCursor(x, y) {
    let inside;
    if (this.xform) {
        inside = this.xform.canMove && this._insideTransformBox(x, y);
    } else {
        const b = this._hasSelection() && !this.selInverted ? this._selectionBounds() : null;
        inside = !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
    }
    this.mainCanvas.style.cursor = inside ? 'move' : 'grab';
}

_transformPointerMove(x, y) {
    const t = this.xform;
    if (!t || !t.dragging) return;
    if (t.mode === 'move') {
        const dx = x - t.grabX, dy = y - t.grabY;
        t.ox = t.oxAtGrab + dx; t.oy = t.oyAtGrab + dy;
        t.cx = t.cxAtGrab + dx; t.cy = t.cyAtGrab + dy;
        this._render();
        return;
    }
    let a = t.angleAtGrab + Math.atan2(y - t.cy, x - t.cx) - t.grabAngle;
    if (this.shiftKey) {
        const step = Math.PI / 12; // 15°
        a = Math.round(a / step) * step;
    }
    t.angle = a;
    this._render();
}

_transformPointerUp() {
    if (!this.xform) return;
    this.xform.dragging = false;
    this.xform.mode = null;
    this.mainCanvas.style.cursor = 'grab';
}

// Angle in whole degrees, -180..180.
_transformDegrees() {
    if (!this.xform) return 0;
    let d = Math.round(this.xform.angle * 180 / Math.PI) % 360;
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d;
}

// Rotated corners of the floating piece, in canvas coordinates.
_transformCorners() {
    const t = this.xform;
    const cos = Math.cos(t.angle), sin = Math.sin(t.angle);
    const w = t.piece.width, h = t.piece.height;
    return [[t.ox, t.oy], [t.ox + w, t.oy], [t.ox + w, t.oy + h], [t.ox, t.oy + h]].map(([px, py]) => ({
        x: t.cx + (px - t.cx) * cos - (py - t.cy) * sin,
        y: t.cy + (px - t.cx) * sin + (py - t.cy) * cos
    }));
}

// Draw the floating piece (called while rendering its layer).
_drawTransformPiece(ctx) {
    const t = this.xform;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(t.cx, t.cy);
    ctx.rotate(t.angle);
    ctx.drawImage(t.piece, t.ox - t.cx, t.oy - t.cy);
    ctx.restore();
}

// Box around the floating piece and a mark at its centre.
_drawTransformBox(ctx) {
    const t = this.xform;
    const z = this.zoomLevel;
    const c = this._transformCorners();
    this._ants(ctx, p => {
        p.moveTo(c[0].x, c[0].y);
        for (let i = 1; i < 4; i++) p.lineTo(c[i].x, c[i].y);
        p.closePath();
    });
    const r = 6 / z;
    this._ants(ctx, p => {
        p.moveTo(t.cx + r, t.cy);
        p.arc(t.cx, t.cy, r, 0, Math.PI * 2);
        p.moveTo(t.cx - r * 1.8, t.cy); p.lineTo(t.cx + r * 1.8, t.cy);
        p.moveTo(t.cx, t.cy - r * 1.8); p.lineTo(t.cx, t.cy + r * 1.8);
    }, false);
}

// Put the rotated piece into the layer.
_commitTransform() {
    const t = this.xform;
    if (!t) return;
    this.xform = null;
    const l = t.layer;

    const TWO_PI = Math.PI * 2;
    let norm = t.angle % TWO_PI;
    if (norm < 0) norm += TWO_PI;
    const quarter = Math.round(norm / (Math.PI / 2));
    const isCardinal = Math.abs(norm - quarter * Math.PI / 2) < 1e-6;

    let cos = Math.cos(t.angle), sin = Math.sin(t.angle);
    if (isCardinal) { cos = Math.round(cos); sin = Math.round(sin); }

    const c = this._transformCornersFor(t, cos, sin);
    let minX = Math.min(...c.map(p => p.x)), minY = Math.min(...c.map(p => p.y));
    const maxX = Math.max(...c.map(p => p.x)), maxY = Math.max(...c.map(p => p.y));
    // 90° turns: land exactly on whole pixels so nothing gets blurred.
    let shiftX = 0, shiftY = 0;
    if (isCardinal) {
        shiftX = Math.round(minX) - minX;
        shiftY = Math.round(minY) - minY;
        minX += shiftX;
        minY += shiftY;
    }

    // Grow the layer if the rotated piece reaches outside it.
    const layerXBefore = l.x, layerYBefore = l.y;
    let nx, ny, nw, nh;
    if (t.whole) {
        nx = Math.floor(minX); ny = Math.floor(minY);
        nw = Math.ceil(maxX + shiftX) - nx; nh = Math.ceil(maxY + shiftY) - ny;
    } else {
        nx = Math.min(l.x, Math.floor(minX));
        ny = Math.min(l.y, Math.floor(minY));
        nw = Math.max(l.x + l.canvas.width, Math.ceil(maxX + shiftX)) - nx;
        nh = Math.max(l.y + l.canvas.height, Math.ceil(maxY + shiftY)) - ny;
    }
    if (t.whole || nx !== l.x || ny !== l.y || nw !== l.canvas.width || nh !== l.canvas.height) {
        const grown = document.createElement('canvas');
        grown.width = Math.max(1, nw);
        grown.height = Math.max(1, nh);
        const gctx = grown.getContext('2d');
        if (!t.whole) gctx.drawImage(l.canvas, l.x - nx, l.y - ny);
        l.canvas = grown;
        l.ctx = gctx;
        l.x = nx;
        l.y = ny;
    }

    const layerShiftX = layerXBefore - l.x, layerShiftY = layerYBefore - l.y;
    const ctx = l.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = !isCardinal;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(t.cx - l.x + shiftX, t.cy - l.y + shiftY);
    ctx.transform(cos, sin, -sin, cos, 0, 0);
    ctx.drawImage(t.piece, t.ox - t.cx, t.oy - t.cy);
    ctx.restore();

    // The pixels have moved, so the old selection no longer matches them:
    // the move tool takes it along, the rotate tool clears it.
    if (!t.whole) {
        if (t.keepSelection && isCardinal && quarter % 4 === 0) {
            this._translateSelection(Math.round(t.cx - t.cx0 + shiftX), Math.round(t.cy - t.cy0 + shiftY), layerShiftX, layerShiftY);
        } else {
            this._clearSelection();
        }
    }

    this._refreshLayersPanel();
    this._render();
}

_transformCornersFor(t, cos, sin) {
    const w = t.piece.width, h = t.piece.height;
    return [[t.ox, t.oy], [t.ox + w, t.oy], [t.ox + w, t.oy + h], [t.ox, t.oy + h]].map(([px, py]) => ({
        x: t.cx + (px - t.cx) * cos - (py - t.cy) * sin,
        y: t.cy + (px - t.cx) * sin + (py - t.cy) * cos
    }));
}

// Move tool -------------------------------------------------------
// Drag to move the active layer; with a selection, drag to move the
// selected pixels (the selection moves along).
_moveToolDown(e, x, y) {
    this._commitTransform();
    const l = this.activeLayer;
    if (!l || !l.visible) return;
    if (this._hasSelection()) {
        if (!this._beginTransform()) return;
        const t = this.xform;
        t.keepSelection = true;
        t.dragging = true;
        t.mode = 'move';
        t.grabX = x; t.grabY = y;
        t.oxAtGrab = t.ox; t.oyAtGrab = t.oy;
        t.cxAtGrab = t.cx; t.cyAtGrab = t.cy;
    } else {
        this.saveState();
        this.dragLayer = l;
        this.dragOffX = x - l.x;
        this.dragOffY = y - l.y;
        this._moveStart = { layer: l, x: l.x, y: l.y };
    }
    this.mainCanvas.setPointerCapture(e.pointerId);
    this._render();
}

_moveToolUp() {
    if (this.xform && this.xform.keepSelection) {
        const t = this.xform;
        if (t.ox === t.oxAtGrab && t.oy === t.oyAtGrab) {
            this._cancelTransform();   // just a click: nothing moved
        } else {
            this._commitTransform();
        }
    }
    // A click without moving the layer leaves no undo step behind.
    const m = this._moveStart;
    if (m && m.layer.x === m.x && m.layer.y === m.y) this.undoStack.pop();
    this._moveStart = null;
    this.dragLayer = null;
}

// Move the selection outline by (dx, dy) canvas pixels. layerShiftX/Y: how far
// the active layer's own coordinates moved (when it grew), for wand selections.
_translateSelection(dx, dy, layerShiftX = 0, layerShiftY = 0) {
    if (this.sel) { this.sel.x += dx; this.sel.y += dy; }
    if (this.selCircle) { this.selCircle.cx += dx; this.selCircle.cy += dy; }
    if (this.selPoly) this.selPoly.points.forEach(p => { p.x += dx; p.y += dy; });
    const w = this.magicWandSelection;
    if (w && w.pixels) {
        const lx = dx + layerShiftX, ly = dy + layerShiftY;
        const moved = {
            pixels: w.pixels.map(k => {
                const c = k.indexOf(',');
                return `${+k.slice(0, c) + lx},${+k.slice(c + 1) + ly}`;
            }),
            x: w.x + dx, y: w.y + dy,
            width: w.width, height: w.height,
            layerX: w.layerX + lx, layerY: w.layerY + ly,
            bounds: w.bounds && { minX: w.bounds.minX + dx, minY: w.bounds.minY + dy, maxX: w.bounds.maxX + dx, maxY: w.bounds.maxY + dy }
        };
        this.magicWandSelection = moved;
        if (this.currentSelection === w || this.currentSelection) this.currentSelection = moved;
    }
}

// Esc: put everything back as it was.
_cancelTransform() {
    const t = this.xform;
    if (!t) return;
    this.xform = null;
    const l = t.layer;
    l.canvas.width = t.before.width;
    l.canvas.height = t.before.height;
    l.ctx = l.canvas.getContext('2d');
    l.ctx.drawImage(t.before, 0, 0);
    l.x = t.layerX;
    l.y = t.layerY;
    this.undoStack.pop(); // the state saved when the piece was lifted
    this.mainCanvas.style.cursor = this.tool === 'rotate' ? 'grab' : this.mainCanvas.style.cursor;
    this._render();
}

_closePolygonSelection() {
    if (!this.selPoly || this.selPoly.closed) return;
    const pts = this.selPoly.points;
    // A double-click can add the same point twice; drop near-duplicates at the end.
    while (pts.length > 1) {
        const a = pts[pts.length - 1], b = pts[pts.length - 2];
        if (Math.hypot(a.x - b.x, a.y - b.y) <= 1) pts.pop(); else break;
    }
    if (pts.length >= 3) {
        this.selPoly.closed = true;
    } else {
        this.selPoly = null; // not enough points for an area
    }
    this.selPolyCursor = null;
    this._render();
}

// Called whenever the active tool changes.
_onToolChanged() {
    this._commitTransform();
    this._endSelectionClip();
    // Bake any layer rotation into its pixels once the rotate tool is put down,
    // so every other tool (effects, selections, text, wand...) works on the
    // rotated result instead of the unrotated original.
    if (this.tool !== 'rotate') this._flattenAllRotations();
    // Drop an unfinished polygon when switching away from the polygon tool.
    if (this.tool !== 'selectpoly' && this.selPoly && !this.selPoly.closed) {
        this.selPoly = null;
        this.selPolyCursor = null;
    }
    this._render();
}

_flattenAllRotations() {
    let changed = false;
    this.layers.forEach(l => {
        if (l.rotation) { this._flattenLayerRotation(l); changed = true; }
    });
    if (changed) this._refreshLayersPanel();
}

_ensureLayerFlattened(layer) {
    if (layer && layer.rotation) {
        this._flattenLayerRotation(layer);
    }
}

_flattenLayerRotation(layer) {
    if (!layer || !layer.rotation) return;

    const theta = layer.rotation;
    const w = layer.canvas.width, h = layer.canvas.height;

    const TWO_PI = Math.PI * 2;
    let norm = theta % TWO_PI;
    if (norm < 0) norm += TWO_PI;
    const cardinalEps = 1e-6;
    const cardinals = [0, Math.PI / 2, Math.PI, Math.PI * 1.5, TWO_PI];
    const isCardinal = cardinals.some(a => Math.abs(norm - a) < cardinalEps);

    let cos, sin;
    if (isCardinal) {
        cos = Math.round(Math.cos(theta));
        sin = Math.round(Math.sin(theta));
    } else {
        cos = Math.cos(theta);
        sin = Math.sin(theta);
    }

    const corners = [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: 0, y: h },
        { x: w, y: h }
    ].map(p => ({
        x: p.x * cos - p.y * sin,
        y: p.x * sin + p.y * cos
    }));

    const minX = Math.min(...corners.map(c => c.x));
    const maxX = Math.max(...corners.map(c => c.x));
    const minY = Math.min(...corners.map(c => c.y));
    const maxY = Math.max(...corners.map(c => c.y));

    const newW = Math.max(1, Math.round(maxX - minX));
    const newH = Math.max(1, Math.round(maxY - minY));

    const tmp = document.createElement('canvas');
    tmp.width = newW;
    tmp.height = newH;
    const tctx = tmp.getContext('2d');

    if (isCardinal) {
        tctx.imageSmoothingEnabled = false;
    } else {
        // Arbitrary angle: resampling is unavoidable, so at least use
        // the highest-quality interpolation available.
        tctx.imageSmoothingEnabled = true;
        tctx.imageSmoothingQuality = 'high';
    }

    tctx.save();
    tctx.translate(-minX, -minY);
    if (isCardinal) {
        tctx.transform(cos, sin, -sin, cos, 0, 0);
    } else {
        tctx.rotate(theta);
    }
    tctx.drawImage(layer.canvas, 0, 0);
    tctx.restore();

    // Shift the layer's position so the baked (unrotated) canvas lands
    // in exactly the same place on screen as the rotated one did.
    layer.x += minX;
    layer.y += minY;
    layer.canvas = tmp;
    layer.ctx = tctx;
    layer.rotation = 0;
}

_bindCanvas() {

    // Centre the canvas by default (margin:auto centres it in the scroll
    // area and still lets a large canvas scroll from its left edge).
    document.getElementById('canvasWrapper').style.margin = 'auto';

    const cv = this.mainCanvas;
    // Right-click on a selection shows the selection context menu.
    // (Not while a rotation is in progress.)
    const selMenu = document.getElementById('selContextMenu');
    const hideSelMenu = () => { selMenu.style.display = 'none'; };
    cv.addEventListener('contextmenu', e => {
        e.preventDefault();
        if (this.xform || !this._hasSelection()) { hideSelMenu(); return; }
        selMenu.style.display = 'block';
        // Keep the menu inside the viewport
        const mw = selMenu.offsetWidth, mh = selMenu.offsetHeight;
        selMenu.style.left = Math.min(e.clientX, window.innerWidth - mw - 4) + 'px';
        selMenu.style.top  = Math.min(e.clientY, window.innerHeight - mh - 4) + 'px';
    });
    document.getElementById('selMenuInverse').addEventListener('click', () => {
        hideSelMenu();
        this._invertSelection();
    });
    document.addEventListener('pointerdown', e => {
        if (!selMenu.contains(e.target)) hideSelMenu();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSelMenu(); });
    window.addEventListener('blur', hideSelMenu);

    // Double-click closes an in-progress polygon selection.
    cv.addEventListener('dblclick', () => {
        if (this.tool === 'selectpoly') this._closePolygonSelection();
    });
    // touch-action: none lets the browser hand touch/pen input straight to us
    // as pointer events instead of trying to scroll/zoom the page with it.
    cv.style.touchAction = 'none';

    // View options
    document.getElementById('align-canvas').addEventListener('change', e => {
        document.getElementById('canvasWrapper').style.margin = e.target.checked ? 'auto' : '0';
    });

    document.getElementById('preview-canvas').addEventListener('change', e => {
        document.getElementById('thumbnail-box').hidden = !e.target.checked;
    });

    // Light theme (all colours are CSS variables, see :root and body.light)
    document.getElementById('ux-contrast').addEventListener('change', e => {
        document.body.classList.toggle('light', e.target.checked);
    });

    // Tabs unticked: the tab bar floats compactly over the top-left of the canvas area
    document.getElementById('ux-tabs').addEventListener('change', e => {
        const bar = document.getElementById('tab-bar');
        if (e.target.checked) {
            bar.style.position = bar.style.left = bar.style.top = '';
        } else {
            const r = document.getElementById('canvasScroll').getBoundingClientRect();
            bar.style.position = 'absolute';
            bar.style.left = (r.left + 8) + 'px';
            bar.style.top = (r.top + 8) + 'px';
        }
    });

    document.getElementById('show-toolbox').addEventListener('change', e => {
        document.getElementById('dock').style.display = e.target.checked ? '' : 'none';
    });

    cv.addEventListener('click', (e) => {
        switch (this.tool) {
            case 'wand':

            const { x: canvasX, y: canvasY } = this._canvasXY(e);

            // Make selection
            this._clearSelection();
            const selection = this.magicWand.select(canvasX, canvasY);
            this.magicWandSelection = selection;
            if (selection && selection.width > 0 && selection.height > 0) {
                this.currentSelection = selection;
                this._render();
            } else {
                console.log('No valid selection made');
            }

            break;
        }
    });

    cv.addEventListener('pointerup', e=> {
            switch (this.tool) {
                case 'brush':
                this.stopDrawing();
                break;
                case 'eraser':
                this._stopErasing();
                break;
            }
        this._render();
    });

    cv.addEventListener('pointermove', e=> {
            switch (this.tool) {
                case 'brush':
                    if (e.buttons !== undefined ? !(e.buttons & 1) : e.button !== 0) return;
                    const {x, y} = this._canvasXY(e);
                    this.draw(e,x,y);
                break;
            }
        }
    );

    cv.addEventListener('pointerdown', e => {
    const {x, y} = this._canvasXY(e);
    
    /* Middle mouse = drag active layer */
    if (e.button === 1) {
        e.preventDefault();
        this._commitTransform();
        const l = this.activeLayer; if (!l) return;
        this.dragLayer = l;
        this.dragOffX  = x - l.x;
        this.dragOffY  = y - l.y;
        cv.setPointerCapture(e.pointerId);   // keep dragging past the canvas edge
    }
    
    if (e.button !== 0) return;

    // Alt+click picks a colour while painting, filling, erasing or writing text
    if (e.altKey && ['brush', 'fill', 'text', 'eraser'].includes(this.tool)) {
        e.preventDefault();
        this._pickColor(x, y);
        return;
    }

    switch (this.tool) {
    case 'pointer':
        this._moveToolDown(e, x, y);
    break;
    case 'brush':
        this._ensureLayerFlattened(this.activeLayer);
        cv.setPointerCapture(e.pointerId);
        this.startDrawing(e,x,y);
    break;
    case 'select':
    this._clearSelection();
    cv.setPointerCapture(e.pointerId);   // keep selecting past the canvas edge
    this.selDrawing  = true;
    this.selStartX   = x;
    this.selStartY   = y;
    this.sel         = { x, y, w: 0, h: 0 };
    break;

    case 'selectcircle':
    this._clearSelection();
    cv.setPointerCapture(e.pointerId);   // keep selecting past the canvas edge
    this.selCircleDrawing  = true;
    this.selCircleStartX   = x;
    this.selCircleStartY   = y;
    this.selCircle         = { cx: x, cy: y, rx: 0, ry: 0 };
    break;

    case 'selectpoly': {
        // Click to add points; click the first point, double-click or press Enter to close.
        if (!this.selPoly || this.selPoly.closed) {
            this._clearSelection();
            this.selPoly = { points: [{ x, y }], closed: false };
        } else {
            const pts = this.selPoly.points;
            const first = pts[0], last = pts[pts.length - 1];
            const closeDist = 8 / this.zoomLevel;
            if (pts.length >= 3 && Math.hypot(x - first.x, y - first.y) <= closeDist) {
                this._closePolygonSelection();
            } else if (Math.hypot(x - last.x, y - last.y) > 1) {
                pts.push({ x, y });
            }
        }
        this._render();
        break;
    }

    case 'eraser':
         this._ensureLayerFlattened(this.activeLayer);
         this.saveState();   // one undo step for the whole eraser stroke
         this._eraserClip = this._selectionClipPath(this.activeLayer);
         this.eraserDrawing = true;
         cv.setPointerCapture(e.pointerId);   // keep erasing past the canvas edge
         this._erase(e);
    break;

    case 'fill': {

        let useDock = false;

        this.color = document.getElementById('colorPicker').value || this.color;

        const l = this.activeLayer; if (!l) return;
        this._ensureLayerFlattened(l);
        const px = x - l.x, py = y - l.y;
        
        if (this._hasSelection()) {
            // Fill within the selection (rectangle, ellipse, polygon, wand, or inverted)
            this.saveState();
            this._fillSelection(l, this.color);
            this._render();
            } else {
                this._floodFill(l, px, py, this.color);
            }
            break;
        }
        
    case 'text':
    this.textPending = {x, y};
    this._openTextModal();
    break;

    case 'eyedropper':
    cv.setPointerCapture(e.pointerId);
    this._picking = true;
    this._pickColor(x, y);
    break;

    case 'rotate':
    this._transformPointerDown(e, x, y);
    break;
this._render();
}
});

cv.addEventListener('pointermove', e => {
const { x, y } = this._canvasXY(e);
document.getElementById('statusCoords').textContent =
`X: ${Math.round(x)}  Y: ${Math.round(y)}`;

if (this.tool === 'rotate' || this.tool === 'pointer') {
    if (this.xform && this.xform.dragging) {
        this._transformPointerMove(x, y);
        return;
    }
    if (this.tool === 'rotate') this._transformHoverCursor(x, y);
}

if (this.dragLayer) {
    this.dragLayer.x = x - this.dragOffX;
    this.dragLayer.y = y - this.dragOffY;
    this._render();
    return;
}

if (this.tool === 'eyedropper' && this._picking) {
    this._pickColor(x, y);
    return;
}

if (this.tool === 'eraser' && this.eraserDrawing) {
    this._erase(e);
    return;
}

if (this.selDrawing && this.tool === 'select') {
    // dragged past the edge: select up to the edge of the document
    const ex = Math.max(0, Math.min(cv.width, x)), ey = Math.max(0, Math.min(cv.height, y));
    this.sel = this._normalizeRect(this.selStartX, this.selStartY, ex, ey);
    this._render();
    return;
}

if (this.tool === 'selectpoly' && this.selPoly && !this.selPoly.closed) {
    this.selPolyCursor = { x, y };
    this._render();
    return;
}

if (this.selCircleDrawing && this.tool === 'selectcircle') {
    const rx = Math.abs(x - this.selCircleStartX) / 2;
    const ry = Math.abs(y - this.selCircleStartY) / 2;
    const cx = (x + this.selCircleStartX) / 2;
    const cy = (y + this.selCircleStartY) / 2;
    this.selCircle = { cx, cy, rx, ry };
    this._render();
return;
}


});

cv.addEventListener('pointerup', e => {
    if (this.dragLayer) {
        this.dragLayer = null;
        this.mainCanvas.style.cursor = this.tool === 'pointer' ? 'move' : 'crosshair';
    }
    
    if (this.selDrawing) {
        this.selDrawing = false;
        if (this.sel && this.sel.w > 0 && this.sel.h > 0) {
            // Selection complete
        }
    }
    
    if (this.selCircleDrawing) {
        this.selCircleDrawing = false;
        if (this.selCircle && (this.selCircle.rx > 0 || this.selCircle.ry > 0)) {
            // Circle selection complete
        }
    }
    
    if (this.tool === 'eraser') {
        this.eraserDrawing = false;
        this._stopErasing();
    }

    if (this.tool === 'rotate') {
        this._transformPointerUp();
    }

    if (this.tool === 'pointer') {
        this._moveToolUp();
    }

    this._picking = false;
    
    if (cv.hasPointerCapture && cv.hasPointerCapture(e.pointerId)) {
        cv.releasePointerCapture(e.pointerId);
    }
});

cv.addEventListener('dblclick', () => {
    if (this.xform) this._commitTransform();
});

cv.addEventListener('pointerleave', e => {
        if (this.dragLayer) {
            this.dragLayer = null;
            this.mainCanvas.style.cursor = 'crosshair';
        }
        if (this.selDrawing) {
            this.selDrawing = false;
        }
        if (this.selCircleDrawing) {
            this.selCircleDrawing = false;
        }
        if (this.tool === 'eraser') {
            this.eraserDrawing = false;
        }
    });
}

_erase(e) {
    if (!this.eraserDrawing || !this.activeLayer) return;
    this.eraserDrawing = true;
    const { x, y } = this._canvasXY(e);
    const l = this.activeLayer; if (!l) return;
    const px = x - l.x, py = y - l.y;

    const s = document.getElementById('eraser-dock-size').value || this.eraserSize;

    // Only erase inside the selection, if there is one.
    const clip = this._eraserClip;
    l.ctx.save();
    if (clip) l.ctx.clip(clip.path, clip.rule);
    l.ctx.clearRect(px - s/2, py - s/2, s, s);
    l.ctx.restore();
    this._render();
}

_stopErasing() {
    this.eraserDrawing = false;
    this._eraserClip = null;
    this._erase();
}

_openTextModal() {
    document.getElementById('textModal').classList.add('open');
    document.getElementById('textInput').value = '';
    document.getElementById('textInput').focus();
}

async _detectSystemFonts() {
    const statusEl = document.getElementById('fontDetectStatus');
    const selectEl = document.getElementById('fontFaces');
    const btnEl = document.getElementById('btnDetectFonts');

    if (!('queryLocalFonts' in window)) {
        statusEl.textContent = 'Not supported in this browser (Chrome or Edge only).';
        statusEl.style.color = '#e88';
        return;
    }

    btnEl.disabled = true;
    statusEl.style.color = '#888';
    statusEl.textContent = 'Requesting permission…';

    try {
        const fonts = await window.queryLocalFonts();

        // Dedupe by family name and sort alphabetically
        const families = [...new Set(fonts.map(f => f.family))].sort((a, b) => a.localeCompare(b));

        if (families.length === 0) {
            statusEl.textContent = 'No fonts returned.';
            statusEl.style.color = '#e88';
            return;
        }

        // Remove a previously-inserted "Installed on this device" group, if any
        const oldGroup = selectEl.querySelector('optgroup[data-detected="1"]');
        if (oldGroup) oldGroup.remove();

        const group = document.createElement('optgroup');
        group.label = `Installed on this device (${families.length})`;
        group.dataset.detected = '1';

        families.forEach(family => {
            const opt = document.createElement('option');
            opt.value = family;
            opt.textContent = family;
            group.appendChild(opt);
        });

        selectEl.insertBefore(group, selectEl.firstChild);
        statusEl.textContent = `Loaded ${families.length} installed fonts.`;
        statusEl.style.color = '#8c8';
    } catch (err) {
        if (err.name === 'NotAllowedError') {
            statusEl.textContent = 'Permission denied.';
        } else if (err.name === 'SecurityError') {
            statusEl.textContent = 'Blocked - this page must be served over HTTPS or localhost.';
        } else {
            statusEl.textContent = 'Could not read system fonts: ' + err.message;
        }
        statusEl.style.color = '#e88';
    } finally {
        btnEl.disabled = false;
    }
}

_saveModal() {
    document.getElementById('saveModal').classList.add('open');
}

_saveSelectionModal() {
    document.getElementById('saveSelectionModal').classList.add('open');
}

_closeSaveModal() {
    document.getElementById('saveModal').classList.remove('open');
}

_closeSaveSelectionModal() {
    document.getElementById('saveSelectionModal').classList.remove('open');
}

_openCSSEditor() {
    document.getElementById('effectEditorWindow').classList.add('open');
}

_closeCSSModal() {
    document.getElementById('effectEditorWindow').classList.remove('open');
}

_closeTextModal() {
    document.getElementById('textModal').classList.remove('open');
}

_effects(reapply = false) {
    const effect = document.getElementById('effects').value.trim();

    if (effect === 'replacecolor') {
        document.getElementById('effects').value = '';
        this._openReplaceColorModal();
        return;
    }

    // Glitches open a dialog with a live preview; Reapply repeats the last one with a new seed.
    if (effect.startsWith('glitch-')) {
        const fx = effect.slice(7);
        if (reapply && this._glitchLast && this._glitchLast.fx === fx) this._reapplyGlitch();
        else this._openGlitchModal(fx);
        return;
    }

    this.saveState();
    const layer = this.activeLayer;

    // With an active selection, effects only change the selected area.
    // Flips/rotations move the whole layer and collage builds new layers,
    // so those stay whole-layer; fill already handles selections itself.
    const wholeLayerEffects = ['fliph', 'flipv', 'flip90cw', 'flip90ccw', 'filllayer', 'collage'];
    let before = null;
    if (layer && this._hasSelection() && !wholeLayerEffects.includes(effect)) {
        this._ensureLayerFlattened(layer);
        before = document.createElement('canvas');
        before.width = layer.canvas.width;
        before.height = layer.canvas.height;
        before.getContext('2d').drawImage(layer.canvas, 0, 0);
    }

    switch(effect) {
        // flips put the flipped copy on a new layer; the original stays as it is
        case 'fliph':
        this._flipToNewLayer('h');
        break;
        case 'flipv':
        this._flipToNewLayer('v');
        break;
        case 'flip90cw':
        this._flipToNewLayer(90);
        break;
        case 'flip90ccw':
        this._flipToNewLayer(270);
        break;
        case 'filllayer':
        this._fillLayer(layer);
        break;
        case 'blur':
        this._blur(layer,5);
        break;
        case 'dropshadow':
        this._dropshadow(layer, 5);
        break;
        case 'brightness':
        this._brightness(layer, 50);
        break;
        case 'satred':
        this._sat(layer, 'red', 50);
        break;
        case 'satgreen':
        this._sat(layer, 'green', 50);
        break;
        case 'satblue':
        this._sat(layer, 'blue', 50);
        break;
        case 'noise':
        this._noise(layer, 5);
        break;
        case 'contrast':
        this._minimalEffect("contrast", layer);
        break;
        case 'grayscale':
        this._minimalEffect("grayscale", layer);
        break;
        case 'hue':
        this._minimalEffect("hue", layer);
        break;
        case 'invert':
        this._minimalEffect("invert", layer);
        break;
        case 'opacity':
        this._minimalEffect("opacity", layer);
        break;
        case 'saturate':
        this._minimalEffect("saturate", layer);
        break;
        case 'sepia':
        this._minimalEffect("sepia", layer);
        break;
        case 'scrap':
        this._paper('scrap',layer);
        break;
        case 'finegrain':
        this._paper('finegrain',layer);
        break;
        case 'ricepaper':
        this._paper('ricepaper',layer);
        break;
        case 'thinlines':
        this._paper('thinlines',layer);
        break;
        case 'lines':
        this._paper('lines',layer);
        break;
        case 'confetti':
        this._paper('confetti',layer);
        break;
        case 'confetti2':
        this._paper('confetti2',layer);
        break;
        case 'laminate':
        this._paper('laminate',layer);
        break;
        case 'brushed':
        this._paper('brushed',layer);
        break;
        case 'collage':
        this._collage(layer);
        break;              
        case 'waves':
        this._waves(layer, 'sin', 10, 0.05);
        break;
        case 'sine':
        this._waves(layer, 'sin', 15, 0.04);
        break;
        case 'tangent':
        this._waves(layer, 'tan', 25, 0.03);
        break;
        case 'cosine':
        this._waves(layer, 'cos', 20, 0.05);
        break;
        case 'square':
        this._waves(layer, 'square', 30, 0.02);
        break;
        case 'sawtooth':
        this._waves(layer, 'sawtooth', 25, 0.03);
        break;
        case 'waves2':
        this._waves(layer, 'sin2', 10, 0.05);
        break;
        case 'sine2':
        this._waves(layer, 'sin2', 15, 0.04);
        break;
        case 'tangent2':
        this._waves(layer, 'tan2', 25, 0.03);
        break;
        case 'cosine2':
        this._waves(layer, 'cos2', 20, 0.05);
        break;
        case 'square2':
        this._waves(layer, 'square2', 30, 0.02);
        break;
        case 'sawtooth2':
        this._waves(layer, 'sawtooth2', 25, 0.03);
        break;
        default:
        if (effect.startsWith('photo-')) this._photoFilter(layer, effect.slice(6));
        break;
    }

    if (before) this._restrictToSelection(layer, before);
    
    this._render();
}

_openReplaceColorModal() {
    const layer = this.activeLayer;
    if (!layer) return;

    this._ensureLayerFlattened(layer);
    this.saveState();

    this._replaceColorLayer = layer;
    this._replaceColorOriginal = document.createElement('canvas');
    this._replaceColorOriginal.width = layer.canvas.width;
    this._replaceColorOriginal.height = layer.canvas.height;
    this._replaceColorOriginal.getContext('2d').drawImage(layer.canvas, 0, 0);

    document.getElementById('replaceColorFrom').value =
    document.getElementById('colorPicker').value || '#000000';
    document.getElementById('replaceColorTo').value =
    document.getElementById('colorPicker').value || this.color || '#000000';
    document.getElementById('replaceColorTolerance').value = 10;
    document.getElementById('replaceColorToleranceVal').textContent = '10';
    document.getElementById('replaceColorKeepAlpha').checked = true;

    document.getElementById('replaceColorModal').classList.add('open');
    this._updateReplaceColorPreview();
}

_hexToRgb(hex) {
    const clean = (hex || '#000000').replace('#', '');
    const num = parseInt(clean, 16) || 0;
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

_updateReplaceColorPreview() {
    const layer = this._replaceColorLayer;
    if (!layer || !this._replaceColorOriginal) return;

    const from = this._hexToRgb(document.getElementById('replaceColorFrom').value);
    const to   = this._hexToRgb(document.getElementById('replaceColorTo').value);
    const tolerance = parseInt(document.getElementById('replaceColorTolerance').value, 10) || 0;
    const keepAlpha = document.getElementById('replaceColorKeepAlpha').checked;

    const w = layer.canvas.width, h = layer.canvas.height;

    // Always redraw from the untouched snapshot first, never from
    // whatever the previous preview pass left behind.
    layer.ctx.clearRect(0, 0, w, h);
    layer.ctx.drawImage(this._replaceColorOriginal, 0, 0);

    const imageData = layer.ctx.getImageData(0, 0, w, h);
    const data = imageData.data;

    // Colour distance is measured in CIE Lab (delta E), which follows what the
    // eye sees: the same tolerance picks up about as much of a dark colour as of
    // a light one. Plain RGB distance lumps dark shades of other hues together.
    const lin = this._srgbToLinearLUT || (this._srgbToLinearLUT = (() => {
        const t = new Float32Array(256);
        for (let v = 0; v < 256; v++) {
            const c = v / 255;
            t[v] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        }
        return t;
    })());
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const lab = (r, g, b, out) => {
        const R = lin[r], G = lin[g], B = lin[b];
        const fx = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
        const fy = f( 0.2126 * R + 0.7152 * G + 0.0722 * B);
        const fz = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
        out[0] = 116 * fy - 16; out[1] = 500 * (fx - fy); out[2] = 200 * (fy - fz);
    };
    const ref = [0, 0, 0], px = [0, 0, 0];
    lab(from.r, from.g, from.b, ref);

    // Fully replaced up to 70% of the tolerance, then fading out, so edges
    // and anti-aliasing blend instead of breaking into blotches.
    const full = tolerance * 0.7, fade = tolerance - full;
    const cache = new Map();   // photos repeat colours a lot: remember each one's weight

    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue; // skip fully transparent pixels
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        let wgt = cache.get(key);
        if (wgt === undefined) {
            lab(data[i], data[i + 1], data[i + 2], px);
            const d = Math.hypot(px[0] - ref[0], px[1] - ref[1], px[2] - ref[2]);
            wgt = d <= full ? 1 : (fade > 0 && d < tolerance ? (tolerance - d) / fade : 0);
            if (cache.size < 1 << 20) cache.set(key, wgt);
        }
        if (wgt <= 0) continue;
        data[i]     += (to.r - data[i])     * wgt;
        data[i + 1] += (to.g - data[i + 1]) * wgt;
        data[i + 2] += (to.b - data[i + 2]) * wgt;
        if (!keepAlpha) data[i + 3] += (255 - data[i + 3]) * wgt;
    }

    layer.ctx.putImageData(imageData, 0, 0);
    // Only inside the selection, if there is one.
    if (this._hasSelection()) this._restrictToSelection(layer, this._replaceColorOriginal);
    this._render();
}

_applyReplaceColor() {
    document.getElementById('replaceColorModal').classList.remove('open');
    this._replaceColorOriginal = null;
    this._replaceColorLayer = null;
    this._render();
}

_cancelReplaceColor() {
    const layer = this._replaceColorLayer;
    if (layer && this._replaceColorOriginal) {
        layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        layer.ctx.drawImage(this._replaceColorOriginal, 0, 0);
    }
    document.getElementById('replaceColorModal').classList.remove('open');
    this._replaceColorOriginal = null;
    this._replaceColorLayer = null;
    this._render();
}

// ---- Glitch filters (see the Glitch object): a dialog with sliders and a live preview.

// Copy of the layer as it is now: the glitch always starts from this, never from its own result.
_glitchSnapshot(layer) {
    this._ensureLayerFlattened(layer);
    const c = document.createElement('canvas');
    c.width = layer.canvas.width;
    c.height = layer.canvas.height;
    c.getContext('2d').drawImage(layer.canvas, 0, 0);
    return c;
}

// Glitch `original` into `layer` (only inside the selection, if there is one).
_glitchRender(layer, original, fx, values, seed) {
    const w = original.width, h = original.height;
    if (!w || !h) return;
    if (!this._glitchSrc || this._glitchSrcFor !== original) {
        this._glitchSrc = original.getContext('2d').getImageData(0, 0, w, h);
        this._glitchSrcFor = original;
    }
    const dst = new ImageData(w, h);
    Glitch.apply(fx, this._glitchSrc, dst, values, seed);
    layer.ctx.putImageData(dst, 0, 0);
    if (this._hasSelection()) this._restrictToSelection(layer, original);
}

_openGlitchModal(fx) {
    const layer = this.activeLayer;
    const def = Glitch.FX[fx];
    if (!layer || !def) return;

    this.saveState();
    this._glitchLayer = layer;
    this._glitchFx = fx;
    this._glitchOriginal = this._glitchSnapshot(layer);

    // start from the settings used last time for this glitch, if any
    const last = this._glitchLast && this._glitchLast.fx === fx ? this._glitchLast : null;
    document.getElementById('glitchTitle').textContent = 'Glitch: ' + def[0];
    const box = document.getElementById('glitchParams');
    box.innerHTML = '';
    def[2].forEach(([label, dflt], i) => {
        const value = Math.round((last ? last.values[i] : dflt) * 100);
        const lab = document.createElement('label');
        lab.style.marginTop = '10px';
        lab.style.display = 'block';
        lab.innerHTML = `${label}: <span id="glitchVal${i}">${value}</span>%`;
        const input = document.createElement('input');
        Object.assign(input, { type: 'range', id: 'glitchP' + i, min: 0, max: 100, value });
        input.style.width = '100%';
        input.addEventListener('input', () => {
            document.getElementById('glitchVal' + i).textContent = input.value;
            this._glitchPreviewSoon();
        });
        box.append(lab, input);
    });

    const usesSeed = fx !== 'duotone';
    document.getElementById('glitchSeedLabel').style.display = usesSeed ? '' : 'none';
    document.getElementById('glitchSeedRow').style.display = usesSeed ? 'flex' : 'none';
    this._setGlitchSeed(last ? last.seed : Math.floor(Math.random() * 1000));

    document.getElementById('glitchModal').classList.add('open');
    this._glitchPreview();
}

_setGlitchSeed(seed) {
    document.getElementById('glitchSeed').value = seed;
    document.getElementById('glitchSeedVal').textContent = seed;
}

_glitchSettings() {
    const n = Glitch.FX[this._glitchFx][2].length;
    const values = Array.from({ length: n }, (_, i) => document.getElementById('glitchP' + i).value / 100);
    return { values, seed: parseInt(document.getElementById('glitchSeed').value, 10) || 0 };
}

// previews are drawn at most once per frame, however fast the sliders move
_glitchPreviewSoon() {
    if (this._glitchRaf) return;
    this._glitchRaf = requestAnimationFrame(() => {
        this._glitchRaf = 0;
        this._glitchPreview();
    });
}

_glitchPreview() {
    const layer = this._glitchLayer;
    if (!layer || !this._glitchOriginal) return;
    const { values, seed } = this._glitchSettings();
    this._glitchRender(layer, this._glitchOriginal, this._glitchFx, values, seed);
    this._render();
}

_closeGlitchModal() {
    document.getElementById('glitchModal').classList.remove('open');
    if (this._glitchRaf) cancelAnimationFrame(this._glitchRaf);
    this._glitchRaf = 0;
    this._glitchOriginal = null;
    this._glitchLayer = null;
    this._glitchSrc = null;
    this._glitchSrcFor = null;
    this._render();
}

_applyGlitch() {
    if (!this._glitchLayer) return;
    this._glitchPreview();                      // make sure the latest settings are in
    this._glitchLast = { fx: this._glitchFx, ...this._glitchSettings() };
    this._closeGlitchModal();
}

_cancelGlitch() {
    const layer = this._glitchLayer;
    if (layer && this._glitchOriginal) {
        layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        layer.ctx.drawImage(this._glitchOriginal, 0, 0);
    }
    this._closeGlitchModal();
}

// Reapply: the same glitch and settings once more on the layer as it is now, with a new seed.
_reapplyGlitch() {
    const layer = this.activeLayer;
    const last = this._glitchLast;
    if (!layer || !last) return;
    this.saveState();
    const original = this._glitchSnapshot(layer);
    last.seed = Math.floor(Math.random() * 1000);
    this._glitchRender(layer, original, last.fx, last.values, last.seed);
    this._glitchSrc = null;
    this._glitchSrcFor = null;
    this._render();
}

// Flip or turn the selected pixels (or, with nothing selected, the whole active
// layer) onto a new layer right above it. The original is left as it is.
// `how`: 'h' = mirror left-right, 'v' = upside down, 90 / 270 = quarter turn
// clockwise / anticlockwise. The copy stays in place; a quarter turn turns it
// around its centre. The undo step was already saved by _effects.
_flipToNewLayer(how) {
    const src = this.activeLayer;
    if (!src) return;

    let piece, b;
    if (this._hasSelection()) {
        const sel = this._selectionImage();
        if (!sel) return;
        piece = sel.canvas;
        b = sel.bounds;
    } else {
        this._ensureLayerFlattened(src);
        piece = src.canvas;
        b = { x: src.x, y: src.y, w: src.canvas.width, h: src.canvas.height };
    }

    const turn = how === 90 || how === 270;
    const w = turn ? b.h : b.w, h = turn ? b.w : b.h;
    const names = { h: 'flipped horizontally', v: 'flipped vertically', 90: 'turned 90° cw', 270: 'turned 90° ccw' };
    const layer = new Layer(w, h, `${src.name} ${names[how]}`);
    const g = layer.ctx;
    g.save();
    if (how === 'h') { g.translate(w, 0); g.scale(-1, 1); }
    else if (how === 'v') { g.translate(0, h); g.scale(1, -1); }
    else { g.translate(w / 2, h / 2); g.rotate(how * Math.PI / 180); g.translate(-b.w / 2, -b.h / 2); }
    g.drawImage(piece, 0, 0);
    g.restore();

    // same place (a quarter turn keeps the same centre), same look
    layer.x = Math.round(b.x + (b.w - w) / 2);
    layer.y = Math.round(b.y + (b.h - h) / 2);
    layer.opacity = src.opacity;
    layer.blend = src.blend;

    this.layers.splice(this.activeIdx + 1, 0, layer);
    this.activeIdx = this.activeIdx + 1;
    this.selectedLayers = [];
    this._clearSelection();
    this._refreshLayersPanel();
    this._updateStatus();
}

_fillLayer(l) {
    if (!l) return;

    // Any selection (rectangle, ellipse, polygon, wand, inverted): fill only inside it.
    if (this._fillSelection(l, this.color)) return;

    // No selection - fill the whole layer.
    l.ctx.save();
    l.ctx.globalCompositeOperation = 'source-over';
    l.ctx.fillStyle = this.color;
    l.ctx.fillRect(0, 0, l.canvas.width, l.canvas.height);
    l.ctx.restore();
}

_minimalEffect(method, l, param = 180) {
    l.ctx.save();
    switch(method) {
        case 'contrast':
        l.ctx.filter = `contrast(1.5)`;
        break;
        case 'grayscale':
        l.ctx.filter = `grayscale(100)`;
        break;
        case 'hue':
        l.ctx.filter = `hue-rotate(90deg)`;
        break;
        case 'invert':
        l.ctx.filter = `invert(50)`;
        break;
        case 'opacity':
        l.ctx.filter = `opacity(0.5)`;
        break;
        case 'saturate':
        l.ctx.filter = `saturate(200%)`;
        break;
        case 'sepia':
        l.ctx.filter = `sepia(50%)`;
        break;
    }
    // Replace the pixels with the filtered version. Drawing the filtered copy
    // over the original left the original showing through (so "Opacity" did
    // nothing on an opaque image).
    const src = document.createElement('canvas');
    src.width = l.canvas.width;
    src.height = l.canvas.height;
    src.getContext('2d').drawImage(l.canvas, 0, 0);
    l.ctx.setTransform(1, 0, 0, 1, 0, 0);
    l.ctx.globalAlpha = 1;
    l.ctx.globalCompositeOperation = 'copy';
    l.ctx.drawImage(src, 0, 0);
    l.ctx.restore();
}

// Photo filter presets, in the style of the looks photographers use.
// Each preset is a recipe of the steps below; any step left out does nothing.
//   mono:     greyscale channel mix [r, g, b]
//   gamma, black, white: tone curve, a number or one per channel [r, g, b]
//             (gamma < 1 brightens; black lifts the shadows, white caps the highlights)
//   contrast: S-curve strength, -1 (flatter) to 1 (punchier)
//   sat, vib: saturation factor, and vibrance (boosts muted colours more)
//   duo:      map the grey tones onto a gradient [shadow rgb, highlight rgb]
//   shadows, highlights: colour offsets [r, g, b] added to dark and light tones
//   vignette: darkening of the edges, 0 to 1
//   grain:    film grain strength
static PHOTO_FILTERS = {
    golden:       { gamma: [0.92, 0.97, 1.08], contrast: 0.15, sat: 1.1, highlights: [18, 8, -14], shadows: [8, 0, -8], vignette: 0.2 },
    cool:         { gamma: [1.06, 1.0, 0.92], contrast: 0.1, sat: 0.95, shadows: [-6, 2, 14], highlights: [-6, 0, 10] },
    tealorange:   { contrast: 0.3, sat: 1.15, shadows: [-22, 8, 20], highlights: [22, 6, -20] },
    vivid:        { contrast: 0.3, sat: 1.1, vib: 0.5 },
    airy:         { gamma: 0.85, contrast: -0.2, black: 0.04, sat: 0.9, highlights: [6, 4, 0] },
    moody:        { gamma: 1.12, contrast: 0.3, black: 0.03, sat: 0.75, shadows: [-10, 4, 10], vignette: 0.3 },
    matte:        { contrast: 0.1, black: 0.08, white: 0.95, sat: 0.85, grain: 0.03 },
    vintage:      { gamma: [0.95, 1.0, 1.1], contrast: 0.15, black: [0.1, 0.07, 0.05], white: [1, 0.97, 0.88], sat: 0.75, highlights: [10, 6, -10], vignette: 0.35, grain: 0.04 },
    instant:      { contrast: 0.15, black: [0.04, 0.07, 0.1], white: [0.97, 0.95, 0.9], sat: 0.9, highlights: [8, 4, -6], vignette: 0.2 },
    lomo:         { contrast: 0.6, sat: 1.35, gamma: [0.97, 1.0, 1.05], vignette: 0.65 },
    crossprocess: { contrast: [0.6, 0.45, 0], black: [0, 0, 0.15], white: [1, 1, 0.8], sat: 1.2, highlights: [6, 10, -12] },
    bleach:       { contrast: 0.6, sat: 0.45, shadows: [-4, 0, 4] },
    bw:           { mono: [0.3, 0.59, 0.11], contrast: 0.2 },
    noir:         { mono: [0.35, 0.55, 0.1], contrast: 0.8, gamma: 1.1, vignette: 0.35, grain: 0.03 },
    bwred:        { mono: [0.8, 0.2, 0], contrast: 0.35 },
    bwmatte:      { mono: [0.3, 0.59, 0.11], contrast: -0.1, black: 0.08, white: 0.96, grain: 0.05 },
    selenium:     { mono: [0.3, 0.59, 0.11], contrast: 0.3, shadows: [12, -6, 10] },
    antique:      { mono: [0.3, 0.59, 0.11], contrast: 0.2, duo: [[50, 30, 15], [245, 225, 190]], vignette: 0.4, grain: 0.04 },
    cyanotype:    { mono: [0.3, 0.59, 0.11], contrast: 0.2, duo: [[16, 38, 84], [230, 240, 250]] },
    vignette:     { vignette: 0.5 },
    grain:        { grain: 0.06 },
};

_photoFilter(l, name) {
    const p = Editor.PHOTO_FILTERS[name];
    if (!l || !p) return;

    const per = (v, d) => Array.isArray(v) ? v : [v ?? d, v ?? d, v ?? d];
    const gamma = per(p.gamma, 1), black = per(p.black, 0), white = per(p.white, 1), contrast = per(p.contrast, 0);

    // one tone curve lookup table per channel
    const luts = [0, 1, 2].map(c => {
        const lut = new Uint8ClampedArray(256);
        const k = Math.max(-1, Math.min(1, contrast[c]));
        for (let i = 0; i < 256; i++) {
            let x = Math.pow(i / 255, gamma[c]);
            x = x + k * (x * x * (3 - 2 * x) - x);
            lut[i] = Math.round((black[c] + (white[c] - black[c]) * x) * 255);
        }
        return lut;
    });

    const w = l.canvas.width, h = l.canvas.height;
    const img = l.ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const sat = p.sat ?? 1, vib = p.vib ?? 0;
    const mono = p.mono, duo = p.duo, sh = p.shadows, hi = p.highlights;
    const vig = p.vignette ?? 0, grain = p.grain ?? 0;
    const cx = w / 2, cy = h / 2;
    const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;

    for (let y = 0, i = 0; y < h; y++) {
        const dy = (y - cy) / cy;
        for (let x = 0; x < w; x++, i += 4) {
            if (d[i + 3] === 0) continue;
            let r = d[i], g = d[i + 1], b = d[i + 2];

            if (mono) r = g = b = clamp(r * mono[0] + g * mono[1] + b * mono[2]);

            r = luts[0][r | 0]; g = luts[1][g | 0]; b = luts[2][b | 0];

            if (sat !== 1 || vib) {
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
                const s = sat * (1 + vib * (1 - chroma));
                r = lum + (r - lum) * s; g = lum + (g - lum) * s; b = lum + (b - lum) * s;
            }

            const L = clamp(0.299 * r + 0.587 * g + 0.114 * b) / 255;

            if (duo) {
                r = duo[0][0] + (duo[1][0] - duo[0][0]) * L;
                g = duo[0][1] + (duo[1][1] - duo[0][1]) * L;
                b = duo[0][2] + (duo[1][2] - duo[0][2]) * L;
            }
            if (sh) { const t = (1 - L) * (1 - L); r += sh[0] * t; g += sh[1] * t; b += sh[2] * t; }
            if (hi) { const t = L * L; r += hi[0] * t; g += hi[1] * t; b += hi[2] * t; }

            if (vig) {
                const dx = (x - cx) / cx;
                const dist = Math.sqrt(dx * dx + dy * dy) / Math.SQRT2;
                const t = Math.max(0, Math.min(1, (dist - 0.3) / 0.7));
                const f = 1 - vig * t * t * (3 - 2 * t);
                r *= f; g *= f; b *= f;
            }
            if (grain) {
                const n = (Math.random() + Math.random() + Math.random() - 1.5) * grain * 255 * (0.3 + 2.8 * L * (1 - L));
                r += n; g += n; b += n;
            }

            d[i] = clamp(r); d[i + 1] = clamp(g); d[i + 2] = clamp(b);
        }
    }
    l.ctx.putImageData(img, 0, 0);
}

_collage(l) {
    l.ctx.save();
    const canvas = l.ctx.canvas;
    l.ctx.clearRect(0, 0, canvas.width, canvas.height);

    const layerCount = Math.floor(Math.random() * 15) + 1;

    for (let i = 4; i < layerCount; i++) {
        this._addLayer('Col: ' + i);
        let layer = this.activeLayer;

        const cx = Math.random() * canvas.width;
        const cy = Math.random() * canvas.height;
        const size = 20 + Math.random() * (Math.max(canvas.width, canvas.height) * 0.5);
        const rotation = Math.random() * Math.PI * 2;
        const alpha = Math.random() * 0.7 + 0.2;

        layer.ctx.save();
        layer.ctx.translate(cx - layer.x, cy - layer.y);
        layer.ctx.rotate(rotation);

        this._randomShapePath(layer.ctx, size);
        layer.ctx.clip();

        layer.ctx.globalAlpha = alpha;
        layer.ctx.fillStyle = this._getRandomSaturatedColor();
        // fillRect needs to cover full layer regardless of translate/rotate,
        // so reset transform for the fill only:
        layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
        layer.ctx.fillRect(0, 0, layer.canvas.width, layer.canvas.height);
        layer.ctx.restore();

        layer.opacity = alpha;

        const amplitude = Math.floor(Math.random() * 4) + 5;
        const frequency = 0.02 + Math.random() * 0.01;
        this._waves(layer, Math.random() < 0.5 ? 'sin' : 'cos', amplitude, frequency);
    }

    l.ctx.restore();
}

// Picks a random shape type and builds its path centered at (0,0)
// Assumes ctx is already translated/rotated to the shape's center.
_randomShapePath(ctx, size) {

    const shapeType = Math.floor(Math.random() * 5); // 0-4

    ctx.beginPath();

    switch (shapeType) {
        case 0: // Ellipse
            this._pathEllipse(ctx, size);
            break;
        case 1: // Rectangle (possibly non-square)
            this._pathRect(ctx, size);
            break;
        case 2: // Triangle
            this._pathPolygon(ctx, size, 3);
            break;
        case 3: // Random polygon (5-9 sides)
            this._pathPolygon(ctx, size, 5 + Math.floor(Math.random() * 5));
            break;
        case 4: // Irregular blob
            this._pathBlob(ctx, size);
            break;
    }
}

_pathEllipse(ctx, size) {
    const rx = size * (0.5 + Math.random() * 0.5);
    const ry = size * (0.5 + Math.random() * 0.5);
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
}

_pathRect(ctx, size) {
    const w = size * (0.6 + Math.random() * 0.8);
    const h = size * (0.6 + Math.random() * 0.8);
    ctx.rect(-w / 2, -h / 2, w, h);
}

// Regular-ish polygon with some radius jitter per vertex for organic look
_pathPolygon(ctx, size, sides) {
    const baseR = size * 0.5;
    for (let s = 0; s < sides; s++) {
        const angle = (Math.PI * 2 * s) / sides;
        const jitter = 0.75 + Math.random() * 0.5; // 0.75-1.25 radius variance
        const r = baseR * jitter;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.closePath();
}

// Smooth organic blob using many points + quadratic curves
_pathBlob(ctx, size) {
    const points = 8 + Math.floor(Math.random() * 5); // 8-12 points
    const baseR = size * 0.5;
    const radii = [];

    for (let p = 0; p < points; p++) {
        radii.push(baseR * (0.6 + Math.random() * 0.6));
    }

    const angleStep = (Math.PI * 2) / points;

    const getPoint = (idx) => {
        const angle = angleStep * idx;
        const r = radii[idx % points];
        return [Math.cos(angle) * r, Math.sin(angle) * r];
    };

    let [startX, startY] = getPoint(0);
    ctx.moveTo(startX, startY);

    for (let p = 0; p < points; p++) {
        const [cx1, cy1] = getPoint(p);
        const [cx2, cy2] = getPoint(p + 1);
        // midpoint for smooth curve control
        const mx = (cx1 + cx2) / 2;
        const my = (cy1 + cy2) / 2;
        ctx.quadraticCurveTo(cx1, cy1, mx, my);
    }
    ctx.closePath();
}

_paper(method, l, amplitude = 10, frequency = 0.05) {
    l.ctx.save();
    const canvas = l.ctx.canvas;
    const imageData = l.ctx.getImageData(0, 0, canvas.width, canvas.height);
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = canvas.width;
    tempCanvas.height = canvas.height;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.putImageData(imageData, 0, 0);
    l.ctx.clearRect(0, 0, canvas.width, canvas.height);
            
            if(method == 'finegrain') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.width) {
                        l.ctx.drawImage(
                        tempCanvas,
                        srcX, Math.random() + y, 1, 1,
                        x, Math.random() + y, 1, 1
                        );
                      }
                     }
                    }
                } else if(method == 'ricepaper') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.width) {
                        l.ctx.drawImage(
                        tempCanvas,
                        srcX, Math.random() + y, 1, 1,
                        x, Math.random() + y + (y * 2), 1, 1
                        );
                  }
                 }
                }
                } else if(method == 'thinlines') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.height; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.height) { 
                        l.ctx.drawImage(
                        tempCanvas,
                        srcX, Math.random() + y, 1, 1,
                        x, Math.random() + y + (y * 2), 10, 1
                        );
                  }
                 }
                }
                }  else if(method == 'lines') {
                    // Ruled lines: keep evenly spaced horizontal lines of the image
                    // (each line shows the image's own pixels at that height).
                    const spacing = 8;   // distance between lines, in px
                    const thickness = 1; // line height, in px
                    for (let y = 0; y < canvas.height; y += spacing) {
                        l.ctx.drawImage(
                        tempCanvas,
                        0, y, canvas.width, thickness,
                        0, y, canvas.width, thickness
                        );
                    }
                } else if(method == 'confetti') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.height) {
                        l.ctx.drawImage(
                        tempCanvas,
                        Math.random() * y, Math.random() * x, 5,5,
                        Math.random() * x, Math.random() * y, 5,5
                        );
                  }
                 }
                }
                } else if(method == 'confetti2') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.height) {
                        l.ctx.drawImage(
                        tempCanvas,
                        Math.random() * y, Math.random() * x, 25,25,
                        Math.random() * x, Math.random() * y, 25,25
                        );
                  }
                 }
                }
                } else if(method == 'laminate') {
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.height) {
                        l.ctx.drawImage(
                        tempCanvas,
                        Math.random() * y, Math.random() * x, (Math.random() * 255), (Math.random() * 25),
                        Math.random() * x, Math.random() * y, (Math.random() * 25), (Math.random() * 255)
                        );
                  }
                 }
                }
                } else if(method == 'brushed') {
                
                    for (let y = 0; y < canvas.height; y++) {
                        for (let x = 0; x < canvas.width; x++) {
                    const srcX = x;
                    if (srcX >= 0 && srcX < canvas.height) {
                        l.ctx.drawImage(
                        tempCanvas,
                        Math.random() + (Math.random() * x * y), x, 10, 1,
                        Math.random() * x, Math.random() + (x * y), (Math.random() * 25), 1
                        );
                        l.ctx.drawImage(
                        tempCanvas,
                        Math.random() + (Math.random() * x * y), y, 10, 1,
                        Math.random() * y, Math.random() + (Math.random() * y * x), (Math.random() * 25), 1
                        );
                  }
                 }
                }
                } else {
                        for (let y = 0; y < canvas.height; y++) {
                            let waveOffset;
                            waveOffset = Math.tan(y * frequency) * (Math.random() * amplitude );
                            for (let x = 0; x < canvas.width; x++) {
                        const srcX = x + waveOffset;
                        if (srcX >= 0 && srcX < canvas.width) {
                            l.ctx.drawImage(
                            tempCanvas,
                            srcX, y, 1, 1,
                            x, y, 1, 1
                            );
                        }
                  }
                 }
                }
            l.ctx.restore();
        }
        
        _waves(l, method = 'sin', amplitude = 10, frequency = 0.05, maxOffset = 50) {
            l.ctx.save();
            const canvas = l.ctx.canvas;
            const imageData = l.ctx.getImageData(0, 0, canvas.width, canvas.height);
            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = canvas.width;
            tempCanvas.height = canvas.height;
            const tempCtx = tempCanvas.getContext('2d');
            tempCtx.putImageData(imageData, 0, 0);
            
            l.ctx.clearRect(0, 0, canvas.width, canvas.height);
            
            for (let y = 0; y < canvas.width; y++) {
                let waveOffset;
                let showMethod;
                switch(method) {
                    case 'tan':
                    waveOffset = Math.tan(y * frequency) * amplitude;
                    // Clamp extreme values
                    waveOffset = Math.min(Math.max(waveOffset, -maxOffset), maxOffset);
                    showMethod = 1;
                    break;
                    case 'cos':
                    waveOffset = Math.cos(y * frequency) * amplitude;
                    showMethod = 1;
                    break;
                    case 'square':
                    waveOffset = (Math.sin(y * frequency * 2) > 0 ? 1 : -1) * amplitude;
                    showMethod = 1;
                    break;
                    case 'sawtooth':
                    waveOffset = (y * frequency % 1) * amplitude * 2 - amplitude;
                    showMethod = 1;
                    break;
                    case 'tan2':
                    waveOffset = Math.tan(y * frequency) * amplitude;
                    // Clamp extreme values
                    waveOffset = Math.min(Math.max(waveOffset, -maxOffset), maxOffset);
                    showMethod = 2;
                    break;
                    case 'cos2':
                    waveOffset = Math.cos(y * frequency) * amplitude;
                    showMethod = 2;
                    break;
                    case 'square2':
                    waveOffset = (Math.sin(y * frequency * 2) > 0 ? 1 : -1) * amplitude;
                    showMethod = 2;
                    break;
                    case 'sawtooth2':
                    waveOffset = (y * frequency % 1) * amplitude * 2 - amplitude;
                    showMethod = 2;
                    break;
                    case 'sin2':
                    waveOffset = Math.sin(y * frequency) * amplitude;
                    showMethod = 2;
                    break;
                    default: // 'sin'
                    waveOffset = Math.sin(y * frequency) * amplitude;
                    showMethod = 1;
                }
                
                for (let x = 0; x < canvas.width; x++) {
                    const srcX = x + waveOffset;
                    if (srcX >= 0 && srcX < canvas.width) {
                        if(showMethod == 1) { 
                        l.ctx.drawImage(tempCanvas, y, srcX, 1, 1, y, x, 1, 1);
                        } else {
                        // creative reverse the x,y
                        l.ctx.drawImage(tempCanvas, y, srcX, 1, 1, x, y, 1, 1);
                        }
                    } 
                }
            }
            
            l.ctx.restore();
        }
        
        _noise(l, intensity = 0.1) {
            l.ctx.save(); // Save current state
            const imageData = l.ctx.getImageData(0, 0, l.ctx.canvas.width, l.ctx.canvas.height);
            const data = imageData.data;
            
            for (let i = 0; i < data.length; i++) {
                // Apply noise to each channel (R, G, B, A)
                data[i] += (Math.random() - 0.5) * 255 * intensity;
                // Clamp values between 0-255
                data[i] = Math.max(0, Math.min(255, data[i]));
            }
            
            l.ctx.putImageData(imageData, 0, 0);
            l.ctx.restore(); // Restore to original state
        }
 

        _sat(l, method, value = 10) {
            l.ctx.save();
            const imageData = l.ctx.getImageData(0, 0, l.ctx.canvas.width, l.ctx.canvas.height);
            
                if(method == 'red') {
                    for (let i = 0; i < imageData.data.length; i += 4) {
                        imageData.data[i] += 500;
                    }
                }
                if(method == 'green') {
                    for (let i = 0; i < imageData.data.length; i += 4) {
                        imageData.data[i+1] += 500;
                    }
                }   
                if(method == 'blue') {
                    for (let i = 0; i < imageData.data.length; i += 4) {
                        imageData.data[i+2] += 500;
                    }
                }                         
            l.ctx.putImageData(imageData, 0, 0);
            l.ctx.restore(); // Restore to original state
        }
        
        _brightness(l, value = 10) {
            l.ctx.save();
            const imageData = l.ctx.getImageData(0, 0, l.ctx.canvas.width, l.ctx.canvas.height);
            for (let i = 0; i < imageData.data.length; i += 4) {
                imageData.data[i] += value;     // Red
                imageData.data[i+1] += value;   // Green
                imageData.data[i+2] += value;   // Blue
            }
            l.ctx.putImageData(imageData, 0, 0);
            l.ctx.restore(); // Restore to original state
        }
        
        _blur(l, radius = 25) {
            l.ctx.save();
        l.ctx.filter = `blur(${radius}px)`;
        l.ctx.drawImage(l.canvas, 0, 0);
        //l.ctx.filter = 'none'; // Reset filter
        l.ctx.restore();
    }
    
    _dropshadow(l, radius = 5) {
        // Save the current context state
        l.ctx.save();
        
        // Set shadow properties
        l.ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
        l.ctx.shadowBlur = radius;
        l.ctx.shadowOffsetX = radius;
        l.ctx.shadowOffsetY = radius;
        
        // Draw the layer's content (which will cast the shadow)
        l.ctx.drawImage(l.canvas, 0, 0);
        
        // Restore the context to remove the shadow
        l.ctx.restore();
    }
    
    async _insertText() {
        const text = document.getElementById('textInput').value.trim();

        let fontface = document.getElementById('fontFace').value || 'Arial';
        const fontfaces = document.getElementById('fontFaces').value;

        const serif = document.getElementById('serif').value || 'sans-serif';
        const size = parseInt(document.getElementById('fontSizeInput').value) || 24;

        if (fontfaces != "") { fontface = fontfaces; }

        if (!text || !this.textPending) { this._closeTextModal(); return; }

        const {x, y} = this.textPending;
        this.textPending = null; // also stops a second Enter from inserting twice
        const color = this.color;

        // a bundled font has to be loaded before the canvas can draw with it
        try {
            await this._loadBundledFont(fontface);
        } catch (err) {
            const statusEl = document.getElementById('fontDetectStatus');
            statusEl.style.color = '#e88';
            statusEl.textContent = `Could not load ${fontface}; using ${serif}.`;
        }

        // quote a single family name so names with digits or symbols work ("Press Start 2P")
        const family = /[",']/.test(fontface) ? fontface : `"${fontface}"`;
        const font = `${size}px ${family}, ${serif}`;

        this.saveState();

        const tmp = document.createElement('canvas').getContext('2d');
        tmp.font = font;
        tmp.textBaseline = 'middle';
        const metrics = tmp.measureText(text);
        const tw = Math.ceil(metrics.width) * 12; // generous padding
        // tall enough for swashes and accents that reach past the font size
        const reach = Math.max(size / 2, metrics.actualBoundingBoxAscent || 0, metrics.actualBoundingBoxDescent || 0);
        const th = Math.ceil(reach) * 2 + 24;

        const nl = this._addLayer(`Text: "${text.slice(0,12)}"`);
        nl.canvas.width  = tw;
        nl.canvas.height = th;
        nl.ctx = nl.canvas.getContext('2d');

        nl.ctx.font         = font;
        nl.ctx.fillStyle    = color;
        nl.ctx.textBaseline = 'middle';
        nl.ctx.textAlign    = 'left';
        nl.ctx.fillText(text, tw/2, th/2);

        nl.x = x - tw/2;
        nl.y = y - th/2;

        this._closeTextModal();
        this._render();
    }

_resizecanvasPercent(c,percent) {
    this.saveState();
    
    const originalWidth = c.width;
    const originalHeight = c.height;

    const newWidth = Math.round(originalWidth * (percent / 100));
    const newHeight = Math.round(originalHeight * (percent / 100));
    
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = originalWidth;
    tempCanvas.height = originalHeight;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.drawImage(c, 0, 0);

    c.width = newWidth;
    c.height = newHeight;
    c.ctx = c.getContext('2d');
    
    c.ctx.drawImage(tempCanvas, 0, 0, newWidth, newHeight);
    
    this._render();
    this._refreshLayersPanel();
}


_resizeLayer(layer, w, h) {
    this.saveState();
    const tempCanvas = document.createElement('canvas');
    const originalWidth = layer.canvas.width;
    const originalHeight = layer.canvas.height;
    tempCanvas.width = originalWidth;
    tempCanvas.height = originalHeight;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.drawImage(layer.canvas, 0, 0);

    layer.canvas.width = w;
    layer.canvas.height = h;
    layer.ctx = layer.canvas.getContext('2d');
    
    layer.ctx.drawImage(tempCanvas, 0, 0, w, h);
    
    this._render();
}

_resizeLayerPercent(layer, percent) {
    this.saveState();
    
    const originalWidth = layer.canvas.width;
    const originalHeight = layer.canvas.height;

    const newWidth = Math.round(originalWidth * (percent / 100));
    const newHeight = Math.round(originalHeight * (percent / 100));
    
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = originalWidth;
    tempCanvas.height = originalHeight;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.drawImage(layer.canvas, 0, 0);

    layer.canvas.width = newWidth;
    layer.canvas.height = newHeight;
    layer.ctx = layer.canvas.getContext('2d');
    
    layer.ctx.drawImage(tempCanvas, 0, 0, newWidth, newHeight);
    
    this._render();
}

  _getRandomSaturatedColor() {
    // Generate random hue (0-360)
    const hue = Math.floor(Math.random() * 360);

    // Set high saturation and value (brightness) for vivid colors
    const saturation = 90 + Math.floor(Math.random() * 10); // 90-100%
    const value = 90 + Math.floor(Math.random() * 10);      // 90-100%

    // Convert HSV to RGB
    const rgb = this._hsvToRgb(hue, saturation, value);

    return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
}

// Helper function to convert HSV to RGB
   _hsvToRgb(h, s, v) {
    s /= 100;
    v /= 100;

    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;

    let r = 0, g = 0, b = 0;

    if (0 <= h && h < 60) {
        r = c; g = x; b = 0;
    } else if (60 <= h && h < 120) {
        r = x; g = c; b = 0;
    } else if (120 <= h && h < 180) {
        r = 0; g = c; b = x;
    } else if (180 <= h && h < 240) {
        r = 0; g = x; b = c;
    } else if (240 <= h && h < 300) {
        r = x; g = 0; b = c;
    } else if (300 <= h && h < 360) {
        r = c; g = 0; b = x;
    }

    r = Math.round((r + m) * 255);
    g = Math.round((g + m) * 255);
    b = Math.round((b + m) * 255);

    return { r, g, b };
}

_applyCSS() {
    this.saveState();
    const csscode = document.getElementById('cssInput').value.trim();
    
    if (!csscode) {
        alert('Please enter CSS rules first');
        return;
    }
    
    const layer = this.activeLayer;
    const canvas = layer.ctx.canvas;
    canvas.style.cssText = csscode;
    this._render();
}

// File picker filter. Extensions are listed explicitly because some file
// pickers (notably on Linux) hide .avif/.webp files under a bare "image/*".
static get IMAGE_ACCEPT() {
    return 'image/*,.png,.jpg,.jpeg,.gif,.webp,.avif,.bmp,.ico,.svg';
}

// Decode an image file; calls onload(img) or shows an error.
_loadImageFile(file, onload) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
        onload(img);
        URL.revokeObjectURL(url);
    };
    img.onerror = () => {
        URL.revokeObjectURL(url);
        const ext = (file.name.split('.').pop() || '').toUpperCase();
        alert(`Could not open "${file.name}". Your browser may not support ${ext || 'this'} images.`);
    };
    img.src = url;
}

_pickImageFile(onfile) {
    const inp = document.createElement('input');
    inp.type   = 'file';
    inp.accept = Editor.IMAGE_ACCEPT;
    inp.onchange = () => {
        const file = inp.files[0];
        if (file) onfile(file);
    };
    inp.click();
}

_openFile() {
    this._pickImageFile(file => {
        this._loadImageFile(file, img => {
            // Only replace the document once the image has decoded successfully
            this.saveState();
            this.layers = [];
            this.activeIdx = -1;
            this._clearSelection();
            // Resize the canvas to match the opened image
            this._resizeCanvas(img.naturalWidth, img.naturalHeight);
            const nl = this._addLayer(file.name);
            nl.ctx.drawImage(img, 0, 0);
            this._refreshLayersPanel();
            this._render();
        });
    });
}

_importFile() {
    this._pickImageFile(file => {
        this._loadImageFile(file, img => {
            // Import as a new layer WITHOUT resizing the canvas
            const nl = this._addLayer(file.name);
            nl.canvas.width = img.naturalWidth;
            nl.canvas.height = img.naturalHeight;
            nl.ctx.drawImage(img, 0, 0);
            this._render();
        });
    });
}

// avif-encoder.js, loaded the first time someone saves as AVIF
_loadAvifEncoder() {
    if (!this._avifEncoderLoad) {
        this._avifEncoderLoad = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'avif-encoder.js';
            script.onload = () => window.GraphiaAvif ? resolve(window.GraphiaAvif) : reject(new Error('AVIF encoder missing'));
            script.onerror = () => { this._avifEncoderLoad = null; reject(new Error('Could not load avif-encoder.js')); };
            document.head.appendChild(script);
        });
    }
    return this._avifEncoderLoad;
}

// Encode a canvas and download it. Browsers silently fall back to PNG for
// formats they can't encode (GIF in all, AVIF in all), so the file extension
// follows what was actually produced, and the user is told. AVIF goes
// through our own encoder (AV1 via WebCodecs) and only falls back to the
// browser when that isn't available.
_downloadCanvas(canvas, imageType, quality, prefix, done) {
    if (imageType === 'avif') {
        this._loadAvifEncoder()
            .then(avif => avif.encode(canvas, quality))
            .then(blob => this._downloadBlob(blob, `${prefix}_${Date.now()}.avif`, done))
            .catch(err => {
                console.warn('AVIF encoding failed:', err);
                this._downloadCanvasNative(canvas, imageType, quality, prefix, done);
            });
        return;
    }
    this._downloadCanvasNative(canvas, imageType, quality, prefix, done);
}

_downloadBlob(blob, filename, done) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 0);
    if (done) done();
}

_downloadCanvasNative(canvas, imageType, quality, prefix, done) {
    canvas.toBlob((blob) => {
        if (!blob) {
            alert(`Format "${imageType}" may not be supported by your browser.`);
            return;
        }

        const wanted = `image/${imageType}`;
        let ext = imageType === 'jpeg' ? 'jpg' : imageType;
        if (blob.type && blob.type !== wanted) {
            const got = blob.type.replace('image/', '');
            ext = got === 'jpeg' ? 'jpg' : got;
            alert(`Your browser can't save ${imageType.toUpperCase()} images, so it was saved as ${got.toUpperCase()} instead.`);
        }

        this._downloadBlob(blob, `${prefix}_${Date.now()}.${ext}`, done);
    }, `image/${imageType}`, quality);
}

_saveFile() {

    this._commitTransform();
    this._render();

    let quality = parseFloat(document.getElementById('qualitySlider').value) / 100;
    let imageType = document.getElementById('imageType').value;

    // the layers only: the canvas on screen also shows the selection outline
    this._downloadCanvas(this._flatCanvas(), imageType, quality, 'image', () => this._closeSaveModal());

}

dataURLtoBlob(dataURL) {
    const [header, data] = dataURL.split(',');
    const mime = header.match(/:(.*?);/)[1];
    const binary = atob(data);
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        arr[i] = binary.charCodeAt(i);
    }
return new Blob([arr], { type: mime });
}

_bindToolbar() {
    document.querySelectorAll('.tool-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            this.tool = btn.dataset.tool;
            const cursors = {
                pointer: 'move', wand: 'crosshair', brush: 'default', select: 'crosshair', selectcircle: 'crosshair', selectpoly: 'crosshair',
                eraser: 'cell', fill: 'crosshair', text: 'text', rotate: 'grab', eyedropper: 'crosshair'
            };
            this.mainCanvas.style.cursor = cursors[this.tool] || 'crosshair';
            document.getElementById('statusTool').textContent = `Tool: ${btn.title.split(' (')[0]}`;
            this._showToolOptions();
            this._onToolChanged();
        
        });
    });

document.getElementById('shapeDropdown').addEventListener('change', e => {
    this._drawShape(e.target.value);
});

document.getElementById('colorPicker').addEventListener('input', e => {
    this.color = e.target.value;
});
document.getElementById('qualitySlider').addEventListener('input', e => {
    this.quality = e.target.value / 100;
    //document.getElementById('qualityVal').textContent = e.target.value + '%';
});
document.getElementById('btnZoomIn').addEventListener('click', () => this.zoomIn());
document.getElementById('btnZoomOut').addEventListener('click', () => this.zoomOut());

document.getElementById('btnResizeLayer').addEventListener('click', () => {
    const layer = this.activeLayer;
    if (!layer) {
        alert("No active layer to resize");
        return;
    }

    const percent = parseFloat(document.getElementById('resizePercent').value);
    if (percent <= 0) {
        alert("Percentage must be greater than 0");
        return;
    }
    
    this._resizeLayerPercent(layer, percent);
});

document.getElementById('btnSaveSel').addEventListener('click', () => {
    this._saveSelectionModal();
});

document.getElementById('btnSave').addEventListener('click', () => {
    this._saveModal();
});

document.getElementById('effects').addEventListener('change', () => {
    this._effects();
});

document.getElementById('regenerate').addEventListener('click', () => {
    this._effects(true);
});

document.getElementById('glitchSeed').addEventListener('input', (e) => {
    document.getElementById('glitchSeedVal').textContent = e.target.value;
    this._glitchPreviewSoon();
});
document.getElementById('btnGlitchRandom').addEventListener('click', () => {
    this._setGlitchSeed(Math.floor(Math.random() * 1000));
    this._glitchPreviewSoon();
});
document.getElementById('btnGlitchOk').addEventListener('click', () => this._applyGlitch());
document.getElementById('btnGlitchCancel').addEventListener('click', () => this._cancelGlitch());

document.getElementById('replaceColorFrom').addEventListener('input', () => this._updateReplaceColorPreview());
document.getElementById('replaceColorTo').addEventListener('input', () => this._updateReplaceColorPreview());
document.getElementById('replaceColorKeepAlpha').addEventListener('change', () => this._updateReplaceColorPreview());
document.getElementById('replaceColorTolerance').addEventListener('input', (e) => {
    document.getElementById('replaceColorToleranceVal').textContent = e.target.value;
    this._updateReplaceColorPreview();
});
document.getElementById('btnReplaceColorOk').addEventListener('click', () => this._applyReplaceColor());
document.getElementById('btnReplaceColorCancel').addEventListener('click', () => this._cancelReplaceColor());
}

_bindKeys() {

    // Track Shift state globally so the brush can switch into straight-line mode
    // at any point during a stroke (pressed or released mid-drag).
    document.addEventListener('keydown', e => {
        if (e.key === 'Shift') this.shiftKey = true;
    });
    document.addEventListener('keyup', e => {
        if (e.key === 'Shift') this.shiftKey = false;
    });
    window.addEventListener('blur', () => { this.shiftKey = false; });

    document.addEventListener('keydown', e => {
    
        if (document.getElementById('textModal').classList.contains('open')) return;
        
        if (e.ctrlKey) {

            switch(e.key.toLowerCase()) {
                case 'o': e.preventDefault(); this._openFile();       break;
                case 's': e.preventDefault(); this._saveFile();       break;
                case 'c': e.preventDefault(); this._copySelection();  break;
                case 'i': e.preventDefault(); this._minimalEffect("invert", this.activeLayer); break;
                case 'v': e.preventDefault(); this._pasteClipboard(); break;
                case 'x': e.preventDefault(); this._cutSelection();   break;
                case 'z': e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); break;
                case 'y': e.preventDefault(); this.redo();            break;
                case 'e': e.preventDefault(); this._mergeSelectedLayers(); break;
                case 'a':
                e.preventDefault();
            this._clearSelection();
            this.sel = {x:0, y:0, w:this.mainCanvas.width, h:this.mainCanvas.height};
            this._render();
            break;
 
        }
        return;
    }
    // typing in a text or number field is not a shortcut
    if (e.target.matches && e.target.matches('input:not([type=range]):not([type=checkbox]):not([type=color]), textarea')) return;

    // 1 ... 9 = brush opacity 10% ... 90%, 0 = 100%
    if (/^[0-9]$/.test(e.key) && this.tool === 'brush' && !e.altKey) {
        this._setBrushOpacity(e.key === '0' ? 100 : parseInt(e.key, 10) * 10);
        return;
    }

    switch(e.key.toLowerCase()) {
        case 'v': document.querySelector('[data-tool="pointer"]').click();      break;
        case 'b': document.querySelector('[data-tool="brush"]').click();        break;
        case 'w': document.querySelector('[data-tool="wand"]').click();         break;
        case 's': document.querySelector('[data-tool="select"]').click();       break;
        case 'c': document.querySelector('[data-tool="selectcircle"]').click(); break;
        case 'e': document.querySelector('[data-tool="eraser"]').click();       break;
        case 'f': document.querySelector('[data-tool="fill"]').click();         break;
        case 't': document.querySelector('[data-tool="text"]').click();         break;
        case 'r': document.querySelector('[data-tool="rotate"]').click();       break;
        case 'i': document.querySelector('[data-tool="eyedropper"]').click();   break;
        case 'p': document.querySelector('[data-tool="selectpoly"]').click();   break;
        case '[':
        case ']': {
            // smaller / bigger brush
            const sizeSel = document.getElementById('brushsize');
            const i = sizeSel.selectedIndex + (e.key === ']' ? 1 : -1);
            if (i >= 0 && i < sizeSel.options.length) sizeSel.selectedIndex = i;
            break;
        }
        case 'enter':
        if (this.xform) { e.preventDefault(); this._commitTransform(); break; }
        if (this.tool === 'selectpoly') this._closePolygonSelection();
        break;
        case 'backspace':
        // Remove the last point of an unfinished polygon
        if (e.target.matches && e.target.matches('input, textarea, select')) break;
        if (this.tool === 'selectpoly' && this.selPoly && !this.selPoly.closed) {
            e.preventDefault();
            this.selPoly.points.pop();
            if (!this.selPoly.points.length) this.selPoly = null;
            this._render();
        }
        break;
        case 'escape':
        if (this.xform) { this._cancelTransform(); break; }
        this._clearSelection();
        this._render();
        break;
    }
});
}

_bindUI() {

    document.getElementById('btnOpen').addEventListener('click', () => this._openFile());
    document.getElementById('btnImport').addEventListener('click', () => this._importFile());
    document.getElementById('btnUndo').addEventListener('click', () => this.undo());
    document.getElementById('btnRedo').addEventListener('click', () => this.redo());
    
    document.getElementById('btnResize').addEventListener('click', () => {

        const percent = parseFloat(document.getElementById('resize-canvas').value);
        if (percent >= 1) {
            this._resizeCanvas(0, 0, percent);
            return;
        }

        const w = parseInt(document.getElementById('inputW').value);
        const h = parseInt(document.getElementById('inputH').value);
        if (w > 0 && h > 0) this._resizeCanvas(w, h);
        
        // reset presetbox
        const selectElement = document.getElementById('presetSize');
        selectElement.options[0].selected = true;
    });

    document.getElementById('presetSize').addEventListener('change', (e) => {
        const val = e.target.value;
        if (!val) return;
        const [w, h] = val.split('x').map(Number);
        document.getElementById('inputW').value = w;
        document.getElementById('inputH').value = h;
    });
    
    document.getElementById('btnDupLayer').addEventListener('click', () => {
        if (this.activeIdx >= 0) this._duplicateLayer(this.activeIdx);
    });
    
    document.getElementById('btnNewLayer').addEventListener('click', () => this._addLayer());
    document.getElementById('btnDelLayer').addEventListener('click', () => this._deleteLayer(this.activeIdx));
    
    document.getElementById('btnTextOk').addEventListener('click',    () => this._insertText());
    document.getElementById('btnDetectFonts').addEventListener('click', () => this._detectSystemFonts());
    document.getElementById('fontFaces').addEventListener('change', e => {
        const name = e.target.value;
        if (!this.bundledFonts || !this.bundledFonts.has(name)) return;
        const statusEl = document.getElementById('fontDetectStatus');
        statusEl.style.color = '#888';
        statusEl.textContent = `Loading ${name}…`;
        this._loadBundledFont(name).then(
            () => { if (document.getElementById('fontFaces').value === name) statusEl.textContent = ''; },
            () => { statusEl.style.color = '#e88'; statusEl.textContent = `Could not load ${name}.`; });
    });
    document.getElementById('applyCss').addEventListener('click',    () => this._applyCSS());
    
    document.getElementById('saveImage').addEventListener('click', () => {
        this._saveFile();
    });

    document.getElementById('saveImageSelection').addEventListener('click', () => {
        this._saveSelectionAsImage();
    });

    //document.getElementById('btnEffectsEditor').addEventListener('click',    () => this._openCSSEditor());
    document.getElementById('btnTextCancel').addEventListener('click', () => { this.textPending = null; this._closeTextModal(); });
    //document.getElementById('cancelCss').addEventListener('click', () => { this._closeCSSModal(); });
    document.getElementById('textInput').addEventListener('keydown', e => {
    if (e.key === 'Enter')  this._insertText();
    if (e.key === 'Escape') { this.textPending = null; this._closeTextModal(); }
    });

    // Populate shapes box.
    let shapeDropdown = document.getElementById('shapeDropdown');
    Object.keys(this.shapeTemplates).forEach((shape) => {
        let option = document.createElement('option');
        option.value = shape;
        option.textContent = shape.charAt(0).toUpperCase() + shape.slice(1);
        shapeDropdown.appendChild(option);
    });
    
}

_updateStatus() {
    const l = this.activeLayer;
document.getElementById('statusLayer').textContent = l ? `Layer: ${l.name}` : 'Layer: -';
document.getElementById('statusRotate').textContent = (this.xform && !this.xform.keepSelection)
? `Rotation: ${this._transformDegrees()}°  (${this.xform.canMove ? 'drag inside to move, outside to rotate · ' : ''}Enter = apply, Esc = cancel)`
: '';

// Add zoom level to status
document.getElementById('statusZoom').textContent = `Zoom: ${Math.round(this.zoomLevel * 100)}%`;

}

// Zoom methods: zoom scales the whole canvas element, not its content.
setZoom(level) {
    this.zoomLevel = Math.max(0.1, Math.min(10, level));
    this._updateStatus();
    this._render();
}

_applyZoomStyle() {
    const cv = this.mainCanvas;
    const w = Math.round(cv.width * this.zoomLevel) + 'px';
    const h = Math.round(cv.height * this.zoomLevel) + 'px';
    if (cv.style.width !== w) cv.style.width = w;
    if (cv.style.height !== h) cv.style.height = h;
    // Show crisp pixels when zoomed in, smooth when zoomed out.
    const rendering = this.zoomLevel > 1 ? 'pixelated' : 'auto';
    if (cv.style.imageRendering !== rendering) cv.style.imageRendering = rendering;
}

zoomIn() {
    this.setZoom(this.zoomLevel * 1.2);
}

zoomOut() {
    this.setZoom(this.zoomLevel / 1.2);
}

_canvasXY(e) {
    // Map screen coordinates to canvas pixels, whatever the CSS (zoom) size is.
    const cv = this.mainCanvas;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * (cv.width / r.width);
    const y = (e.clientY - r.top) * (cv.height / r.height);
return { x: Math.round(x), y: Math.round(y) };
}

saveState() {
    // Any other edit first applies a rotation in progress.
    this._commitTransform();
    this.undoStack.push(this._snapshot());
    if (this.undoStack.length > this.maxUndoSteps) this.undoStack.shift();
    // a new edit: what was undone can no longer be redone
    this.redoStack.length = 0;
    this._updateUndoButtons();
    this._scheduleAutosave();
}

// A copy of the layers, for undo and redo.
_snapshot() {
    return {
        layers: this.layers.map(layer => {
            const copy = new Layer(layer.canvas.width, layer.canvas.height, layer.name);
            copy.visible = layer.visible;
            copy.opacity = layer.opacity;
            copy.blend = layer.blend;
            copy.x = layer.x;
            copy.y = layer.y;
            copy.rotation = layer.rotation;
            copy.ctx.drawImage(layer.canvas, 0, 0);
            return copy;
        }),
        activeIdx: this.activeIdx,
        zoomLevel: this.zoomLevel
    };
}

_restoreSnapshot(state) {
    this.layers = state.layers;
    this.activeIdx = state.activeIdx;
    // Undo only changes the image: the colour and tool you have picked stay
    // as they are.
    this.color = document.getElementById('colorPicker').value || this.color;
    this.zoomLevel = state.zoomLevel;

    // Rotation only stays live while the rotate tool is in use.
    if (this.tool !== 'rotate') this._flattenAllRotations();

    this._refreshLayersPanel();
    this._render();
    this._updateStatus();
    this._updateUndoButtons();
    this._scheduleAutosave();
}

undo() {
    // Ctrl+Z during a rotation cancels it.
    if (this.xform) { this._cancelTransform(); return; }
    if (this.isDrawing || this.undoStack.length === 0) return;
    this.redoStack.push(this._snapshot());
    this._restoreSnapshot(this.undoStack.pop());
}

redo() {
    if (this.xform || this.isDrawing || this.redoStack.length === 0) return;
    this.undoStack.push(this._snapshot());
    this._restoreSnapshot(this.redoStack.pop());
}

_updateUndoButtons() {
    const u = document.getElementById('btnUndo'), r = document.getElementById('btnRedo');
    if (u) u.disabled = !this.undoStack || !this.undoStack.length;
    if (r) r.disabled = !this.redoStack || !this.redoStack.length;
}

_mergeSelectedLayers() {

    this._commitTransform();

    if (this.layers.length <= 1) return;
    
    // Ensure we have selected layers
    if (!this.selectedLayers || this.selectedLayers.length < 2) {
        alert('Please select 2 or more layers to merge (Ctrl+click to select)');
        return;
    }
    
    this.saveState(true); // Force save state for undo
    
    // Sort selected indices to maintain order
    const selectedIndices = [...this.selectedLayers].sort((a, b) => a - b);
    const firstIdx = selectedIndices[0];
    
    // Create merged layer with same dimensions as canvas
    const mergedLayer = new Layer(this.mainCanvas.width, this.mainCanvas.height, 'Merged');
    
    // Draw each selected layer onto the merged layer
    selectedIndices.forEach(idx => {
        const layer = this.layers[idx];
        if (!layer) return;
        
        // Position, rotation, opacity and blend mode, exactly as on screen
        this._drawLayer(mergedLayer.ctx, layer);
    });
    
    // Replace the selected layers with the merged layer
    this.layers = [
    ...this.layers.slice(0, firstIdx),
    mergedLayer,
    ...this.layers.slice(firstIdx + selectedIndices.length)
    ];
    
    // Update active layer and clear selection
    this.activeIdx = firstIdx;
    this.selectedLayers = [];
    this._refreshLayersPanel();
    this._render();
   
}

}

document.addEventListener('DOMContentLoaded', () => {
try { window._editor = new Editor(); }
catch(err) { console.error('Editor failed to start:', err); }
});

class MagicWand {
    constructor(editor) {
        this.editor = editor;
        this.tolerance = 10;
        this.selectedPixels = new Set();
    }

    select(x, y) {
        this.selectedPixels.clear();

        const layer = this.editor.activeLayer;
        if (!layer) {
            console.warn('Magic Wand: No active layer to select from');
            return null;
        }

        this.layerWidth = layer.canvas.width;
        this.layerHeight = layer.canvas.height;

        const layerPoint = this._canvasToLayerCoords(layer, x, y);

        if (layerPoint.x < 0 || layerPoint.x >= this.layerWidth ||
            layerPoint.y < 0 || layerPoint.y >= this.layerHeight) {
            console.warn('Magic Wand: Click outside layer bounds');
            return null;
        }

        let imageData;
        try {
            imageData = layer.ctx.getImageData(0, 0, this.layerWidth, this.layerHeight);
        } catch (e) {
            console.error('Magic Wand: Failed to get image data', e);
            return null;
        }

        const data = imageData.data;

        const startColor = this._getPixelColor(data, layerPoint.x, layerPoint.y);
        if (!startColor) {
            console.warn('Magic Wand: Could not get start color');
            return null;
        }

        this._floodFill(data, layerPoint.x, layerPoint.y, startColor);

        const bounds = this._calculateBounds();

        const mainBounds = {
            minX: bounds.minX + layer.x,
            minY: bounds.minY + layer.y,
            maxX: bounds.maxX + layer.x,
            maxY: bounds.maxY + layer.y
        };

        return {
            pixels: Array.from(this.selectedPixels),
            bounds: mainBounds,
            width: mainBounds.maxX - mainBounds.minX,
            height: mainBounds.maxY - mainBounds.minY,
            x: mainBounds.minX,
            y: mainBounds.minY,
            layerX: bounds.minX,
            layerY: bounds.minY
        };
    }

    _canvasToLayerCoords(layer, canvasX, canvasY) {
        const centerX = layer.x + layer.canvas.width / 2;
        const centerY = layer.y + layer.canvas.height / 2;

        let x = canvasX - centerX;
        let y = canvasY - centerY;

        const cos = Math.cos(-layer.rotation);
        const sin = Math.sin(-layer.rotation);

        const rotatedX = x * cos - y * sin;
        const rotatedY = x * sin + y * cos;

        return {
            x: Math.round(rotatedX + layer.canvas.width / 2),
            y: Math.round(rotatedY + layer.canvas.height / 2)
        };
    }

    _getPixelColor(data, x, y) {
        if (x < 0 || x >= this.layerWidth || y < 0 || y >= this.layerHeight) {
            return null;
        }
        const idx = (y * this.layerWidth + x) * 4;
        if (idx + 3 >= data.length) return null;

        return {
            r: data[idx],
            g: data[idx + 1],
            b: data[idx + 2],
            a: data[idx + 3]
        };
    }

    _floodFill(data, x, y, startColor) {
        const width = this.layerWidth;
        const height = this.layerHeight;
        const queue = [{x, y}];
        const startR = startColor.r, startG = startColor.g, startB = startColor.b;

        let tolerance = document.getElementById('wand-dock-tolerance').value;
        if(tolerance) {
            this.tolerance = tolerance;
        }

        if (startColor.a === 0) return;

        const seen = new Uint8Array(width * height);
        seen[y * width + x] = 1;

        while (queue.length) {
            const {x, y} = queue.pop();
            const idx = (y * width + x) * 4;

            if (idx < 0 || idx + 3 >= data.length) continue;

            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const a = data[idx + 3];

            if (a === 0) continue;

            const colorMatch = (
                Math.abs(r - startR) <= this.tolerance &&
                Math.abs(g - startG) <= this.tolerance &&
                Math.abs(b - startB) <= this.tolerance
            );

            if (!colorMatch) continue;

            this.selectedPixels.add(`${x},${y}`);

            const neighbors = [
                [x+1, y], [x-1, y], [x, y+1], [x, y-1]
            ];

            for (const [nx, ny] of neighbors) {
                if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                const nIdx = ny * width + nx;
                if (seen[nIdx]) continue;
                seen[nIdx] = 1;
                queue.push({x: nx, y: ny});
            }
        }
    }

    _calculateBounds() {
        if (this.selectedPixels.size === 0) return {minX: 0, minY: 0, maxX: 0, maxY: 0};

        let minX = Infinity, minY = Infinity;
        let maxX = -Infinity, maxY = -Infinity;

        this.selectedPixels.forEach(pixel => {
            const [x, y] = pixel.split(',').map(Number);
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        });

        return {minX, minY, maxX, maxY};
    }
}
