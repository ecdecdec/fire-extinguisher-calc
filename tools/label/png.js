/*
 * Чтение и запись PNG без сторонних библиотек (Node и браузер).
 * Поддерживает 8-битную карту меток (оттенки серого, colorType 0) и RGB/RGBA/палитровые PNG.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('node:zlib'));
  else root.FirePng = factory(null);
}(typeof self !== 'undefined' ? self : this, function (zlib) {
  'use strict';

  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes, start, len) {
    let c = 0xffffffff;
    const end = start + len;
    for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function adler32(bytes) {
    let a = 1, b = 0;
    for (let i = 0; i < bytes.length; i++) {
      a = (a + bytes[i]) % 65521;
      b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
  }

  function readU32(b, o) {
    return (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  }

  function writeU32(b, o, v) {
    b[o] = (v >>> 24) & 255;
    b[o + 1] = (v >>> 16) & 255;
    b[o + 2] = (v >>> 8) & 255;
    b[o + 3] = v & 255;
  }

  function concatBytes(parts) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], pos);
      pos += parts[i].length;
    }
    return out;
  }

  function makeChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    writeU32(out, 0, data.length);
    out[4] = type.charCodeAt(0);
    out[5] = type.charCodeAt(1);
    out[6] = type.charCodeAt(2);
    out[7] = type.charCodeAt(3);
    out.set(data, 8);
    writeU32(out, 8 + data.length, crc32(out, 4, 4 + data.length));
    return out;
  }

  function parseChunks(bytes) {
    if (bytes.length < 8) throw new Error('Файл слишком короткий для PNG');
    for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error('Неверная подпись PNG');
    let pos = 8, w = 0, h = 0, depth = 0, colorType = 0, interlace = 0;
    let plte = null, trns = null;
    const idat = [];
    while (pos + 12 <= bytes.length) {
      const len = readU32(bytes, pos);
      const name = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      const data = bytes.subarray(pos + 8, pos + 8 + len);
      if (name === 'IHDR') {
        w = readU32(data, 0);
        h = readU32(data, 4);
        depth = data[8];
        colorType = data[9];
        interlace = data[12];
      } else if (name === 'PLTE') plte = data;
      else if (name === 'tRNS') trns = data;
      else if (name === 'IDAT') idat.push(data);
      else if (name === 'IEND') break;
      pos += 12 + len;
    }
    if (!w || !h) throw new Error('В PNG нет заголовка IHDR');
    if (interlace !== 0) throw new Error('Чересстрочный PNG не поддерживается');
    return { w: w, h: h, depth: depth, colorType: colorType, plte: plte, trns: trns, idat: concatBytes(idat) };
  }

  function unfilterAndDecode(info, raw) {
    const w = info.w, h = info.h, depth = info.depth, ct = info.colorType;
    const channels = ct === 0 ? 1 : ct === 2 ? 3 : ct === 3 ? 1 : ct === 4 ? 2 : ct === 6 ? 4 : 0;
    if (!channels) throw new Error('Неподдерживаемый тип цвета PNG: ' + ct);
    if (depth !== 8 && depth !== 4 && depth !== 2 && depth !== 1 && depth !== 16) {
      throw new Error('Неподдерживаемая глубина PNG: ' + depth);
    }
    const bitsPerPixel = channels * depth;
    const stride = Math.ceil(w * bitsPerPixel / 8);
    const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
    const gray = (ct === 0 && depth === 8) ? new Uint8Array(w * h) : null;
    const rgba = new Uint8ClampedArray(w * h * 4);
    let prev = new Uint8Array(stride);
    const cur = new Uint8Array(stride);

    for (let y = 0; y < h; y++) {
      const rowOff = y * (stride + 1);
      const f = raw[rowOff];
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let p = raw[rowOff + 1 + i];
        if (f === 1) p += a;
        else if (f === 2) p += b;
        else if (f === 3) p += (a + b) >> 1;
        else if (f === 4) {
          const q = a + b - c;
          const pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
          p += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        }
        cur[i] = p & 255;
      }

      const outRow = y * w;
      if (ct === 0 && depth === 8) {
        gray.set(cur, outRow);
        for (let x = 0; x < w; x++) {
          const v = cur[x], o = (outRow + x) * 4;
          rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
          rgba[o + 3] = 255;
        }
      } else if (ct === 6 && depth === 8) {
        rgba.set(cur, outRow * 4);
      } else if (ct === 2 && depth === 8) {
        for (let x = 0; x < w; x++) {
          const s = x * 3, o = (outRow + x) * 4;
          rgba[o] = cur[s]; rgba[o + 1] = cur[s + 1]; rgba[o + 2] = cur[s + 2]; rgba[o + 3] = 255;
        }
      } else if (ct === 4 && depth === 8) {
        for (let x = 0; x < w; x++) {
          const s = x * 2, o = (outRow + x) * 4, v = cur[s];
          rgba[o] = rgba[o + 1] = rgba[o + 2] = v; rgba[o + 3] = cur[s + 1];
        }
      } else if (ct === 3) {
        const plte = info.plte, trns = info.trns;
        const mask = (1 << depth) - 1;
        const perByte = 8 / depth;
        for (let x = 0; x < w; x++) {
          const byteVal = cur[Math.floor(x / perByte)];
          const shift = 8 - depth * (1 + (x % perByte));
          const idx = (byteVal >> shift) & mask;
          const o = (outRow + x) * 4;
          rgba[o] = plte ? plte[idx * 3] : 0;
          rgba[o + 1] = plte ? plte[idx * 3 + 1] : 0;
          rgba[o + 2] = plte ? plte[idx * 3 + 2] : 0;
          rgba[o + 3] = (trns && idx < trns.length) ? trns[idx] : 255;
        }
      } else if (ct === 0 && depth < 8) {
        const mask = (1 << depth) - 1;
        const perByte = 8 / depth;
        const scale = 255 / mask;
        for (let x = 0; x < w; x++) {
          const byteVal = cur[Math.floor(x / perByte)];
          const shift = 8 - depth * (1 + (x % perByte));
          const v = Math.round(((byteVal >> shift) & mask) * scale);
          const o = (outRow + x) * 4;
          rgba[o] = rgba[o + 1] = rgba[o + 2] = v; rgba[o + 3] = 255;
        }
      } else if (depth === 16) {
        for (let x = 0; x < w; x++) {
          const o = (outRow + x) * 4;
          if (ct === 0) {
            const v = cur[x * 2];
            rgba[o] = rgba[o + 1] = rgba[o + 2] = v; rgba[o + 3] = 255;
          } else if (ct === 2) {
            rgba[o] = cur[x * 6]; rgba[o + 1] = cur[x * 6 + 2]; rgba[o + 2] = cur[x * 6 + 4]; rgba[o + 3] = 255;
          } else if (ct === 4) {
            const v = cur[x * 4];
            rgba[o] = rgba[o + 1] = rgba[o + 2] = v; rgba[o + 3] = cur[x * 4 + 2];
          } else if (ct === 6) {
            rgba[o] = cur[x * 8]; rgba[o + 1] = cur[x * 8 + 2]; rgba[o + 2] = cur[x * 8 + 4]; rgba[o + 3] = cur[x * 8 + 6];
          }
        }
      }

      prev.set(cur);
    }

    return { w: w, h: h, colorType: ct, depth: depth, gray: gray, rgba: rgba };
  }

  function buildRawGray(gray, w, h) {
    const raw = new Uint8Array(h * (w + 1));
    for (let y = 0; y < h; y++) {
      const dst = y * (w + 1);
      raw[dst] = 0;
      raw.set(gray.subarray(y * w, (y + 1) * w), dst + 1);
    }
    return raw;
  }

  function buildRawRgba(rgba, w, h) {
    const stride = w * 4;
    const raw = new Uint8Array(h * (stride + 1));
    for (let y = 0; y < h; y++) {
      const dst = y * (stride + 1);
      raw[dst] = 0;
      raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
    }
    return raw;
  }

  function wrapPng(w, h, colorType, compressed) {
    const ihdr = new Uint8Array(13);
    writeU32(ihdr, 0, w);
    writeU32(ihdr, 4, h);
    ihdr[8] = 8;
    ihdr[9] = colorType;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    return concatBytes([
      new Uint8Array(SIG),
      makeChunk('IHDR', ihdr),
      makeChunk('IDAT', compressed),
      makeChunk('IEND', new Uint8Array(0))
    ]);
  }

  // Запасной zlib без сжатия (блоки stored), если CompressionStream недоступен.
  function zlibStore(raw) {
    const maxBlock = 65535;
    const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
    const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
    out[0] = 0x78;
    out[1] = 0x01;
    let pos = 2, src = 0;
    for (let b = 0; b < blocks; b++) {
      const len = Math.min(maxBlock, raw.length - src);
      const last = b === blocks - 1 ? 1 : 0;
      out[pos++] = last;
      out[pos++] = len & 255;
      out[pos++] = (len >>> 8) & 255;
      const nlen = (~len) & 0xffff;
      out[pos++] = nlen & 255;
      out[pos++] = (nlen >>> 8) & 255;
      out.set(raw.subarray(src, src + len), pos);
      pos += len;
      src += len;
    }
    writeU32(out, pos, adler32(raw));
    return out;
  }

  // ---------- синхронные функции для Node ----------

  function readPngBuffer(buf) {
    if (!zlib) throw new Error('readPngBuffer доступен только в Node');
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const info = parseChunks(bytes);
    const raw = new Uint8Array(zlib.inflateSync(info.idat));
    return unfilterAndDecode(info, raw);
  }

  function writeGrayPng(gray, w, h) {
    if (!zlib) throw new Error('writeGrayPng доступен только в Node');
    const raw = buildRawGray(gray, w, h);
    const compressed = new Uint8Array(zlib.deflateSync(raw, { level: 6 }));
    return wrapPng(w, h, 0, compressed);
  }

  function writeRgbaPng(rgba, w, h) {
    if (!zlib) throw new Error('writeRgbaPng доступен только в Node');
    const raw = buildRawRgba(rgba, w, h);
    const compressed = new Uint8Array(zlib.deflateSync(raw, { level: 6 }));
    return wrapPng(w, h, 6, compressed);
  }

  // ---------- асинхронные функции для браузера и Node ----------

  function streamTransform(bytes, Ctor) {
    const cs = new Ctor('deflate');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const reader = cs.readable.getReader();
    const chunks = [];
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) return concatBytes(chunks);
        chunks.push(r.value);
        return pump();
      });
    }
    return pump();
  }

  function encodeGrayPng(gray, w, h) {
    if (zlib) {
      const bytes = writeGrayPng(gray, w, h);
      return Promise.resolve(typeof Blob !== 'undefined' ? new Blob([bytes], { type: 'image/png' }) : bytes);
    }
    const raw = buildRawGray(gray, w, h);
    const compP = typeof CompressionStream !== 'undefined'
      ? streamTransform(raw, CompressionStream).catch(function () { return zlibStore(raw); })
      : Promise.resolve(zlibStore(raw));
    return compP.then(function (compressed) {
      const bytes = wrapPng(w, h, 0, compressed);
      return typeof Blob !== 'undefined' ? new Blob([bytes], { type: 'image/png' }) : bytes;
    });
  }

  function toUint8(input) {
    if (input instanceof Uint8Array) return Promise.resolve(input);
    if (input instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(input));
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
      return input.arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
    }
    return Promise.reject(new Error('Ожидается Blob, ArrayBuffer или Uint8Array'));
  }

  function decodeGrayPng(input) {
    return toUint8(input).then(function (bytes) {
      if (zlib) {
        const dec = readPngBuffer(bytes);
        if (dec.gray) return { w: dec.w, h: dec.h, data: dec.gray };
        const g = new Uint8Array(dec.w * dec.h);
        for (let i = 0; i < g.length; i++) g[i] = dec.rgba[i * 4];
        return { w: dec.w, h: dec.h, data: g };
      }
      const info = parseChunks(bytes);
      if (typeof DecompressionStream !== 'undefined') {
        return streamTransform(info.idat, DecompressionStream).then(function (raw) {
          const dec = unfilterAndDecode(info, raw);
          if (dec.gray) return { w: dec.w, h: dec.h, data: dec.gray };
          const g = new Uint8Array(dec.w * dec.h);
          for (let i = 0; i < g.length; i++) g[i] = dec.rgba[i * 4];
          return { w: dec.w, h: dec.h, data: g };
        });
      }
      // Запасной путь через canvas (для старых браузеров без DecompressionStream).
      return new Promise(function (resolve, reject) {
        const blob = new Blob([bytes], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = function () {
          URL.revokeObjectURL(url);
          const cv = document.createElement('canvas');
          cv.width = img.naturalWidth;
          cv.height = img.naturalHeight;
          const ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
          const g = new Uint8Array(cv.width * cv.height);
          for (let i = 0; i < g.length; i++) g[i] = px[i * 4];
          resolve({ w: cv.width, h: cv.height, data: g });
        };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Не удалось прочитать PNG')); };
        img.src = url;
      });
    });
  }

  return {
    readPngBuffer: readPngBuffer,
    writeGrayPng: writeGrayPng,
    writeRgbaPng: writeRgbaPng,
    encodeGrayPng: encodeGrayPng,
    decodeGrayPng: decodeGrayPng
  };
}));
