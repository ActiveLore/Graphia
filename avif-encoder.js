// AVIF encoder for Graphia.
//
// Browsers can't save AVIF from a canvas (canvas.toBlob falls back to PNG), but
// most can encode AV1 video through WebCodecs. An AVIF file is one AV1 keyframe
// wrapped in a small HEIF container, so this file:
//   1. converts the canvas pixels to 8-bit YUV (BT.601, full range): 4:4:4
//      where the browser can encode it (Chromium), else 4:2:0 (Firefox),
//      which halves colour resolution and blurs coloured edges,
//   2. encodes them as a single AV1 keyframe with VideoEncoder,
//   3. writes the ftyp / meta / mdat boxes around it.
// Transparency is stored the AVIF way: a second, grey AV1 image linked to the
// first as its alpha plane. Only added when the image has transparent pixels.
//
// Exposes window.GraphiaAvif = { isSupported(), encode(canvas, quality) }.
// encode() resolves with an image/avif Blob, or rejects when the browser has no
// usable AV1 encoder.

(function () {
    'use strict';

    // ---------- YUV conversion ----------

    // Planes for an I420 VideoFrame. The coded size is rounded up to even
    // numbers; the extra row/column repeats the edge pixels.
    function toI420(rgba, w, h, alphaOnly) {
        const W = w + (w & 1), H = h + (h & 1);
        const cw = W >> 1, ch = H >> 1;
        const buf = new Uint8Array(W * H + 2 * cw * ch);
        const Y = buf.subarray(0, W * H);
        const U = buf.subarray(W * H, W * H + cw * ch);
        const V = buf.subarray(W * H + cw * ch);

        for (let y = 0; y < H; y++) {
            const sy = y < h ? y : h - 1;
            for (let x = 0; x < W; x++) {
                const sx = x < w ? x : w - 1;
                const i = (sy * w + sx) * 4;
                Y[y * W + x] = alphaOnly
                    ? rgba[i + 3]
                    : clamp(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
            }
        }

        if (alphaOnly) {
            U.fill(128);
            V.fill(128);
            return { buf, W, H, format: 'I420' };
        }

        for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
                let r = 0, g = 0, b = 0;
                for (let dy = 0; dy < 2; dy++) {
                    const sy = Math.min(y * 2 + dy, h - 1);
                    for (let dx = 0; dx < 2; dx++) {
                        const sx = Math.min(x * 2 + dx, w - 1);
                        const i = (sy * w + sx) * 4;
                        r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
                    }
                }
                r /= 4; g /= 4; b /= 4;
                U[y * cw + x] = clamp(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
                V[y * cw + x] = clamp(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
            }
        }
        return { buf, W, H, format: 'I420' };
    }

    // Full-resolution colour: one U and V sample per pixel.
    function toI444(rgba, w, h) {
        const n = w * h;
        const buf = new Uint8Array(n * 3);
        for (let p = 0, i = 0; p < n; p++, i += 4) {
            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
            buf[p] = clamp(0.299 * r + 0.587 * g + 0.114 * b);
            buf[n + p] = clamp(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
            buf[2 * n + p] = clamp(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
        }
        return { buf, W: w, H: h, format: 'I444' };
    }

    function clamp(v) {
        return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }

    // ---------- AV1 encoding (WebCodecs) ----------

    // Smallest AV1 level whose picture-size limits fit the image; the encoder
    // is also offered higher levels in case it refuses the exact one.
    // profile 0 = 4:2:0 ("main"), profile 1 = 4:4:4 ("high")
    function codecCandidates(w, h, profile) {
        const levels = [
            [0, 2048, 1152, 147456], [1, 2816, 1584, 278784],
            [4, 4352, 2448, 665856], [5, 5504, 3096, 1065024],
            [8, 6144, 3456, 2359296], [12, 8192, 4352, 8912896],
            [16, 16384, 8704, 35651584],
        ];
        const fit = levels.find(([, mw, mh, area]) => w <= mw && h <= mh && w * h <= area);
        const idx = [fit ? fit[0] : 31, 31, 16, 12, 8];
        return [...new Set(idx)].map(i => `av01.${profile}.${String(i).padStart(2, '0')}M.08`);
    }

    // Some browsers (Firefox) accept bitrateMode "quantizer" but ignore the
    // quantizer per frame. Encode a small noisy frame at both ends of the scale
    // once: if the sizes match, the quality setting would do nothing, so use a
    // target bitrate instead.
    let quantizerWorks = null;
    async function checkQuantizer(codec) {
        if (quantizerWorks !== null) return quantizerWorks;
        try {
            const n = 64, rgba = new Uint8ClampedArray(n * n * 4);
            let s = 7;
            for (let i = 0; i < rgba.length; i++) { s = (s * 16807) % 2147483647; rgba[i] = s & 255; }
            const config = { codec: codec.replace(/^av01\.\d/, 'av01.0'), width: n, height: n, framerate: 1, latencyMode: 'quality', bitrateMode: 'quantizer' };
            const best = await encodeFrame(config, toI420(rgba, n, n, false), n, n, 1);
            const worst = await encodeFrame(config, toI420(rgba, n, n, false), n, n, 0);
            quantizerWorks = best.length > worst.length * 1.2;
        } catch (e) {
            quantizerWorks = false;
        }
        return quantizerWorks;
    }

    async function pickConfig(w, h, profile) {
        if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
        for (const codec of codecCandidates(w, h, profile)) {
            for (const bitrateMode of ['quantizer', undefined]) {
                if (bitrateMode && !(await checkQuantizer(codec))) continue;
                const config = {
                    codec, width: w, height: h, framerate: 1,
                    latencyMode: 'quality',
                };
                if (bitrateMode) config.bitrateMode = bitrateMode;
                else config.bitrate = 1e6; // replaced per image below
                try {
                    const res = await VideoEncoder.isConfigSupported(config);
                    if (res.supported) return config;
                } catch (e) { /* try the next one */ }
            }
        }
        return null;
    }

    // Encode one I420 frame and return the AV1 bytes of its keyframe.
    function encodeFrame(config, planes, w, h, quality) {
        return new Promise((resolve, reject) => {
            const parts = [];
            const encoder = new VideoEncoder({
                output: (chunk) => {
                    const data = new Uint8Array(chunk.byteLength);
                    chunk.copyTo(data);
                    parts.push(data);
                },
                error: (e) => reject(e),
            });

            const cfg = Object.assign({}, config);
            if (!cfg.bitrateMode) {
                // bits for the whole picture, since there is one frame per second
                cfg.bitrate = Math.max(50000, Math.round(w * h * (0.3 + 4 * quality)));
            }
            encoder.configure(cfg);

            const frame = new VideoFrame(planes.buf, {
                format: planes.format,
                codedWidth: planes.W,
                codedHeight: planes.H,
                visibleRect: { x: 0, y: 0, width: w, height: h },
                displayWidth: w,
                displayHeight: h,
                timestamp: 0,
                colorSpace: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt470bg', fullRange: true },
            });

            const opts = { keyFrame: true };
            if (cfg.bitrateMode === 'quantizer') {
                // AV1 quantizer: 0 (best) .. 63 (smallest)
                opts.av1 = { quantizer: Math.round((1 - quality) * 63) };
            }
            encoder.encode(frame, opts);
            frame.close();

            encoder.flush().then(() => {
                encoder.close();
                if (!parts.length) return reject(new Error('AV1 encoder produced no data'));
                resolve(parts[0]);
            }, reject);
        });
    }

    // ---------- AV1 bitstream helpers ----------

    function readLeb128(bytes, pos) {
        let value = 0, len = 0;
        for (let i = 0; i < 8; i++) {
            const b = bytes[pos + i];
            value += (b & 0x7f) * Math.pow(2, 7 * i);
            len++;
            if (!(b & 0x80)) break;
        }
        return { value, len };
    }

    // Split a temporal unit into OBUs: [{ type, start, end, payloadStart }]
    function splitObus(bytes) {
        const obus = [];
        let pos = 0;
        while (pos < bytes.length) {
            const start = pos;
            const header = bytes[pos++];
            const type = (header >> 3) & 0x0f;
            const hasExt = (header >> 2) & 1;
            const hasSize = (header >> 1) & 1;
            if (hasExt) pos++;
            let size;
            if (hasSize) {
                const leb = readLeb128(bytes, pos);
                pos += leb.len;
                size = leb.value;
            } else {
                size = bytes.length - pos;
            }
            obus.push({ type, start, end: pos + size, payloadStart: pos });
            pos += size;
        }
        return obus;
    }

    function BitReader(bytes, start) {
        let bit = start * 8;
        return {
            f(n) {
                let v = 0;
                for (let i = 0; i < n; i++) {
                    v = v * 2 + ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
                    bit++;
                }
                return v;
            },
            uvlc() {
                let zeros = 0;
                while (!this.f(1)) zeros++;
                return zeros >= 32 ? 0xffffffff : this.f(zeros) + Math.pow(2, zeros) - 1;
            },
            get pos() { return bit; },
        };
    }

    // Parse the sequence header far enough for the av1C box, and find the
    // color_range bit so it can be set to "full range".
    function parseSequenceHeader(bytes, start) {
        const r = BitReader(bytes, start);
        const s = {};
        s.profile = r.f(3);
        r.f(1); // still_picture
        const reduced = r.f(1);
        s.tier = 0;
        let decoderModelInfo = 0, bufferDelayLength = 0;
        if (reduced) {
            s.level = r.f(5);
        } else {
            if (r.f(1)) { // timing_info_present_flag
                r.f(32); r.f(32);
                if (r.f(1)) r.uvlc();
                decoderModelInfo = r.f(1);
                if (decoderModelInfo) {
                    bufferDelayLength = r.f(5) + 1;
                    r.f(32); r.f(5); r.f(5);
                }
            }
            const initialDisplayDelay = r.f(1);
            const opCount = r.f(5) + 1;
            for (let i = 0; i < opCount; i++) {
                r.f(12);
                const level = r.f(5);
                const tier = level > 7 ? r.f(1) : 0;
                if (i === 0) { s.level = level; s.tier = tier; }
                if (decoderModelInfo && r.f(1)) {
                    r.f(bufferDelayLength); r.f(bufferDelayLength); r.f(1);
                }
                if (initialDisplayDelay && r.f(1)) r.f(4);
            }
        }
        const wBits = r.f(4) + 1, hBits = r.f(4) + 1;
        r.f(wBits); r.f(hBits);
        if (!reduced && r.f(1)) { r.f(4); r.f(3); } // frame_id_numbers_present_flag
        r.f(1); r.f(1); r.f(1); // 128x128, filter_intra, intra_edge
        if (!reduced) {
            r.f(1); r.f(1); r.f(1); r.f(1); // interintra, masked, warped, dual_filter
            const orderHint = r.f(1);
            if (orderHint) { r.f(1); r.f(1); }
            let forceScreen = r.f(1) ? 2 : r.f(1);
            if (forceScreen > 0) { if (!r.f(1)) r.f(1); }
            if (orderHint) r.f(3);
        }
        r.f(1); r.f(1); r.f(1); // superres, cdef, restoration

        // color_config
        s.highBitdepth = r.f(1);
        s.twelveBit = (s.profile === 2 && s.highBitdepth) ? r.f(1) : 0;
        s.mono = s.profile === 1 ? 0 : r.f(1);
        let cp = 2, tc = 2, mc = 2;
        if (r.f(1)) { cp = r.f(8); tc = r.f(8); mc = r.f(8); }
        s.colorRangeBit = -1;
        s.sx = 1; s.sy = 1; s.csp = 0;
        if (s.mono) {
            s.colorRangeBit = r.pos; r.f(1);
        } else if (cp === 1 && tc === 13 && mc === 0) {
            s.sx = 0; s.sy = 0;
        } else {
            s.colorRangeBit = r.pos; r.f(1);
            if (s.profile === 0) { s.sx = 1; s.sy = 1; }
            else if (s.profile === 1) { s.sx = 0; s.sy = 0; }
            else if (s.twelveBit) { s.sx = r.f(1); s.sy = s.sx ? r.f(1) : 0; }
            else { s.sx = 1; s.sy = 0; }
            if (s.sx && s.sy) s.csp = r.f(2);
        }
        return s;
    }

    // From the encoder's temporal unit: the item data (without temporal
    // delimiters, as AVIF/ISOBMFF wants) and the av1C box.
    function prepareItem(tu) {
        const obus = splitObus(tu);
        const seq = obus.find(o => o.type === 1);
        if (!seq) throw new Error('AV1 data has no sequence header');

        const kept = obus.filter(o => o.type !== 2); // drop OBU_TEMPORAL_DELIMITER
        const total = kept.reduce((n, o) => n + (o.end - o.start), 0);
        const data = new Uint8Array(total);
        let pos = 0, seqOffset = 0;
        for (const o of kept) {
            if (o === seq) seqOffset = pos;
            data.set(tu.subarray(o.start, o.end), pos);
            pos += o.end - o.start;
        }

        const info = parseSequenceHeader(data, seqOffset + (seq.payloadStart - seq.start));
        if (info.colorRangeBit >= 0) {
            // our samples are full range; say so in the bitstream as well
            data[info.colorRangeBit >> 3] |= 0x80 >> (info.colorRangeBit & 7);
        }

        const seqBytes = data.slice(seqOffset, seqOffset + (seq.end - seq.start));
        const av1C = box('av1C', [
            u8(0x81),
            u8((info.profile << 5) | info.level),
            u8((info.tier << 7) | (info.highBitdepth << 6) | (info.twelveBit << 5) |
               (info.mono << 4) | (info.sx << 3) | (info.sy << 2) | info.csp),
            u8(0),
            seqBytes,
        ]);
        return { data, av1C };
    }

    // ---------- ISOBMFF / HEIF boxes ----------

    function u8(v) { return Uint8Array.of(v & 0xff); }
    function u16(v) { return Uint8Array.of((v >> 8) & 0xff, v & 0xff); }
    function u32(v) { return Uint8Array.of((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff); }
    function str(s) { return new TextEncoder().encode(s); }

    function concat(parts) {
        const len = parts.reduce((n, p) => n + p.length, 0);
        const out = new Uint8Array(len);
        let pos = 0;
        for (const p of parts) { out.set(p, pos); pos += p.length; }
        return out;
    }

    function box(type, parts) {
        const body = concat(parts);
        return concat([u32(body.length + 8), str(type), body]);
    }

    function fullBox(type, version, flags, parts) {
        return box(type, [u8(version), u8(flags >> 16), u16(flags & 0xffff), ...parts]);
    }

    // items: [{ id, data, av1C, alphaOf? }]; width/height of the picture.
    function buildAvif(items, width, height) {
        const ftyp = box('ftyp', [str('avif'), u32(0), str('avif'), str('mif1'), str('miaf')]);

        const hdlr = fullBox('hdlr', 0, 0, [u32(0), str('pict'), u32(0), u32(0), u32(0), u8(0)]);
        const pitm = fullBox('pitm', 0, 0, [u16(1)]);
        const iinf = fullBox('iinf', 0, 0, [
            u16(items.length),
            ...items.map(it => fullBox('infe', 2, 0, [u16(it.id), u16(0), str('av01'), u8(0)])),
        ]);
        const alpha = items.find(it => it.alphaOf);
        const iref = alpha
            ? [fullBox('iref', 0, 0, [box('auxl', [u16(alpha.id), u16(1), u16(alpha.alphaOf)])])]
            : [];

        // property list, 1-based indexes used by ipma
        const props = [];
        const addProp = (p) => { props.push(p); return props.length; };
        const ispe = addProp(fullBox('ispe', 0, 0, [u32(width), u32(height)]));
        const assoc = items.map(it => {
            const list = [[ispe, false], [addProp(it.av1C), true]];
            if (it.alphaOf) {
                list.push([addProp(fullBox('auxC', 0, 0, [str('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha'), u8(0)])), true]);
                list.push([addProp(fullBox('pixi', 0, 0, [u8(1), u8(8)])), false]);
            } else {
                // sRGB primaries + transfer, BT.601 matrix, full range
                list.push([addProp(box('colr', [str('nclx'), u16(1), u16(13), u16(6), u8(0x80)])), false]);
                list.push([addProp(fullBox('pixi', 0, 0, [u8(3), u8(8), u8(8), u8(8)])), false]);
            }
            return { id: it.id, list };
        });
        const ipma = fullBox('ipma', 0, 0, [
            u32(assoc.length),
            ...assoc.map(a => concat([
                u16(a.id), u8(a.list.length),
                ...a.list.map(([idx, essential]) => u8((essential ? 0x80 : 0) | idx)),
            ])),
        ]);
        const iprp = box('iprp', [box('ipco', props), ipma]);

        const makeMeta = (mdatStart) => {
            let offset = mdatStart;
            const iloc = fullBox('iloc', 0, 0, [
                u8(0x44), u8(0x00), u16(items.length),
                ...items.map(it => {
                    const entry = concat([u16(it.id), u16(0), u16(1), u32(offset), u32(it.data.length)]);
                    offset += it.data.length;
                    return entry;
                }),
            ]);
            return fullBox('meta', 0, 0, [hdlr, pitm, iloc, iinf, ...iref, iprp]);
        };

        // the meta box size doesn't depend on the offsets, so measure it first
        const metaLen = makeMeta(0).length;
        const meta = makeMeta(ftyp.length + metaLen + 8);
        const mdat = box('mdat', items.map(it => it.data));
        return new Blob([ftyp, meta, mdat], { type: 'image/avif' });
    }

    // ---------- public API ----------

    async function isSupported() {
        return !!(await pickConfig(64, 64, 0));
    }

    async function encode(canvas, quality) {
        const w = canvas.width, h = canvas.height;
        quality = Math.min(1, Math.max(0, Number.isFinite(quality) ? quality : 0.8));

        const config420 = await pickConfig(w, h, 0);
        if (!config420) throw new Error('This browser has no AV1 encoder');
        const config444 = await pickConfig(w, h, 1);

        const rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
        let hasAlpha = false;
        for (let i = 3; i < rgba.length; i += 4) {
            if (rgba[i] !== 255) { hasAlpha = true; break; }
        }

        let colorTU = null;
        if (config444) {
            try {
                colorTU = await encodeFrame(config444, toI444(rgba, w, h), w, h, quality);
            } catch (e) { /* claimed support but failed: use 4:2:0 */ }
        }
        if (!colorTU) colorTU = await encodeFrame(config420, toI420(rgba, w, h, false), w, h, quality);
        const items = [Object.assign({ id: 1 }, prepareItem(colorTU))];

        if (hasAlpha) {
            // keep edges clean: the alpha plane gets a finer quantizer
            const alphaQuality = Math.min(1, quality + (1 - quality) / 2);
            const alphaTU = await encodeFrame(config420, toI420(rgba, w, h, true), w, h, alphaQuality);
            items.push(Object.assign({ id: 2, alphaOf: 1 }, prepareItem(alphaTU)));
        }

        return buildAvif(items, w, h);
    }

    window.GraphiaAvif = { isSupported, encode };
})();
