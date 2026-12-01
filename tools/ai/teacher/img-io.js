/*
 * Чтение и запись PNG и JPEG без сторонних JS-зависимостей, а также масштабирование
 * снимков (усреднение по площади) и масок классов (ближайший сосед).
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

// ---------- CRC32 для PNG ----------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = data.length;
  const out = Buffer.alloc(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  if (len) data.copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Запись 8-битного PNG в оттенках серого (маски классов 0, 1, 2, 3, 255).
function encodeGrayPng(gray, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8 бит на канал
  ihdr[9] = 0; // оттенки серого
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    const src = y * w;
    const dst = y * (w + 1);
    raw[dst] = 0; // фильтр None
    for (let x = 0; x < w; x++) raw[dst + 1 + x] = gray[src + x];
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function writeGrayPng(file, gray, w, h) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodeGrayPng(gray, w, h));
}

// Запись 8-битного RGB или RGBA PNG.
function encodeRgbaPng(rgba, w, h, withAlpha) {
  const bpp = withAlpha ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = withAlpha ? 6 : 2;
  const stride = w * bpp;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0;
    let s = y * w * 4;
    let d = dst + 1;
    if (withAlpha) {
      for (let x = 0; x < w; x++) {
        raw[d++] = rgba[s++];
        raw[d++] = rgba[s++];
        raw[d++] = rgba[s++];
        raw[d++] = rgba[s++];
      }
    } else {
      for (let x = 0; x < w; x++) {
        raw[d++] = rgba[s++];
        raw[d++] = rgba[s++];
        raw[d++] = rgba[s++];
        s++;
      }
    }
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function writeRgbaPng(file, rgba, w, h, withAlpha) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodeRgbaPng(rgba, w, h, !!withAlpha));
}

// ---------- Чтение PNG (оттенки серого, палитра, RGB, RGBA, 1/2/4/8/16 бит) ----------

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
}

function decodePngBuffer(buf, fileLabel) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Некорректный заголовок PNG: ' + (fileLabel || ''));
  }
  let pos = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (name === 'PLTE') {
      plte = data;
    } else if (name === 'tRNS') {
      trns = data;
    } else if (name === 'IDAT') {
      idat.push(data);
    } else if (name === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (interlace !== 0) return null; // чересстрочный PNG отдадим на запасной декодер (PIL)
  const channelsMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const ch = channelsMap[type] || 0;
  if (!ch || !w || !h) throw new Error('Неподдерживаемый PNG (' + type + ', ' + depth + '): ' + (fileLabel || ''));
  const bitsPerPx = ch * depth;
  const bpp = Math.max(1, bitsPerPx >> 3);
  const stride = Math.ceil(w * bitsPerPx / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rgba = new Uint8ClampedArray(w * h * 4);
  let prev = new Uint8Array(stride);

  for (let y = 0; y < h; y++) {
    const rowStart = y * (stride + 1);
    const f = raw[rowStart];
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = raw[rowStart + 1 + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) v += paeth(a, b, c);
      cur[i] = v & 255;
    }
    const outRow = y * w * 4;
    if (type === 6 && depth === 8) {
      rgba.set(cur, outRow);
    } else if (type === 2 && depth === 8) {
      for (let x = 0, s = 0, d = outRow; x < w; x++, s += 3, d += 4) {
        rgba[d] = cur[s]; rgba[d + 1] = cur[s + 1]; rgba[d + 2] = cur[s + 2]; rgba[d + 3] = 255;
      }
    } else if (type === 0 && depth === 8) {
      for (let x = 0, d = outRow; x < w; x++, d += 4) {
        const g = cur[x];
        rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = 255;
      }
    } else if (type === 4 && depth === 8) {
      for (let x = 0, s = 0, d = outRow; x < w; x++, s += 2, d += 4) {
        const g = cur[s];
        rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = cur[s + 1];
      }
    } else if (type === 3) {
      const mask = (1 << depth) - 1;
      const perByte = 8 / depth;
      for (let x = 0, d = outRow; x < w; x++, d += 4) {
        const byteVal = cur[(x / perByte) | 0];
        const shift = 8 - depth * ((x % perByte) + 1);
        const idx = (byteVal >> shift) & mask;
        const p3 = idx * 3;
        rgba[d] = plte && p3 + 2 < plte.length ? plte[p3] : idx;
        rgba[d + 1] = plte && p3 + 2 < plte.length ? plte[p3 + 1] : idx;
        rgba[d + 2] = plte && p3 + 2 < plte.length ? plte[p3 + 2] : idx;
        rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    } else if (type === 0 && depth < 8) {
      const mask = (1 << depth) - 1;
      const perByte = 8 / depth;
      const scale = Math.round(255 / mask);
      for (let x = 0, d = outRow; x < w; x++, d += 4) {
        const byteVal = cur[(x / perByte) | 0];
        const shift = 8 - depth * ((x % perByte) + 1);
        const g = ((byteVal >> shift) & mask) * scale;
        rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = 255;
      }
    } else if (depth === 16) {
      const step = ch * 2;
      for (let x = 0, s = 0, d = outRow; x < w; x++, s += step, d += 4) {
        if (type === 0) {
          const g = cur[s];
          rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = 255;
        } else if (type === 4) {
          const g = cur[s];
          rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = cur[s + 2];
        } else if (type === 2) {
          rgba[d] = cur[s]; rgba[d + 1] = cur[s + 2]; rgba[d + 2] = cur[s + 4]; rgba[d + 3] = 255;
        } else {
          rgba[d] = cur[s]; rgba[d + 1] = cur[s + 2]; rgba[d + 2] = cur[s + 4]; rgba[d + 3] = cur[s + 6];
        }
      }
    } else {
      throw new Error('Неподдерживаемый формат PNG (' + type + ', ' + depth + '): ' + (fileLabel || ''));
    }
    prev = cur;
  }
  return { w: w, h: h, rgba: rgba, colorType: type };
}

function readMaskPng(file) {
  const buf = fs.readFileSync(file);
  const res = decodePngBuffer(buf, file);
  if (!res) throw new Error('Чересстрочный PNG маски не поддерживается: ' + file);
  const n = res.w * res.h;
  const labels = new Uint8Array(n);
  for (let i = 0; i < n; i++) labels[i] = res.rgba[i * 4];
  return { w: res.w, h: res.h, labels: labels };
}

// ---------- Чтение JPEG и прочих форматов (через PIL при наличии) ----------

let cachedPython = undefined;

function findPython() {
  if (cachedPython !== undefined) return cachedPython;
  const cands = [];
  if (process.env.LOCALAPPDATA) {
    cands.push(path.join(process.env.LOCALAPPDATA, 'firecalc-build', 'ai-venv', 'Scripts', 'python.exe'));
  }
  cands.push('python3', 'python');
  for (let i = 0; i < cands.length; i++) {
    const cmd = cands[i];
    if (cmd.indexOf(path.sep) >= 0 && !fs.existsSync(cmd)) continue;
    try {
      const out = execFileSync(cmd, ['-c', 'import PIL; print("ok")'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
      });
      if (out.trim() === 'ok') {
        cachedPython = cmd;
        return cachedPython;
      }
    } catch (e) { /* пробуем следующий вариант */ }
  }
  cachedPython = null;
  return null;
}

const PY_DECODE = [
  'import sys, struct',
  'from PIL import Image, ImageOps',
  'im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGBA")',
  'w, h = im.size',
  'sys.stdout.buffer.write(struct.pack("<II", w, h))',
  'sys.stdout.buffer.write(im.tobytes())'
].join('\n');

function readImageViaPil(file) {
  const py = findPython();
  if (!py) throw new Error('Для чтения JPEG нужен Python с Pillow (ai-venv): ' + file);
  const out = execFileSync(py, ['-c', PY_DECODE, file], {
    maxBuffer: 192 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  if (out.length < 8) throw new Error('Пустой ответ декодера для: ' + file);
  const w = out.readUInt32LE(0);
  const h = out.readUInt32LE(4);
  const expected = w * h * 4;
  if (out.length < 8 + expected) throw new Error('Обрезан буфер картинки: ' + file);
  const rgba = new Uint8ClampedArray(expected);
  rgba.set(out.subarray(8, 8 + expected));
  return { w: w, h: h, rgba: rgba };
}

function readImage(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const decoded = decodePngBuffer(buf, file);
    if (decoded) return { w: decoded.w, h: decoded.h, rgba: decoded.rgba };
  }
  return readImageViaPil(file);
}

// ---------- Кодирование базового RGB JPEG (4:4:4, чистый JS без зависимостей) ----------

const ZIGZAG = new Uint8Array([
  0,  1,  5,  6, 14, 15, 27, 28,
  2,  4,  7, 13, 16, 26, 29, 42,
  3,  8, 12, 17, 25, 30, 41, 43,
  9, 11, 18, 24, 31, 40, 44, 53,
 10, 19, 23, 32, 39, 45, 52, 54,
 20, 22, 33, 38, 46, 51, 55, 60,
 21, 34, 37, 47, 50, 56, 59, 61,
 35, 36, 48, 49, 57, 58, 62, 63
]);

const BASE_Y_QT = [
  16, 11, 10, 16,  24,  40,  51,  61,
  12, 12, 14, 19,  26,  58,  60,  55,
  14, 13, 16, 24,  40,  57,  69,  56,
  14, 17, 22, 29,  51,  87,  80,  62,
  18, 22, 37, 56,  68, 109, 103,  77,
  24, 35, 55, 64,  81, 104, 113,  92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103,  99
];

const BASE_C_QT = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99
];

// Стандартные таблицы Хаффмана из JPEG Annex K.
const STD_DC_Y_NRCODES = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_Y_VALUES  = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_Y_NRCODES = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_Y_VALUES  = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
];
const STD_DC_C_NRCODES = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_C_VALUES  = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_C_NRCODES = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_C_VALUES  = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
];

function buildHuff(nrcodes, values) {
  const codes = new Int32Array(256);
  const lens = new Uint8Array(256);
  let code = 0, idx = 0;
  for (let len = 1; len <= 16; len++) {
    for (let j = 0; j < nrcodes[len]; j++) {
      const sym = values[idx++];
      codes[sym] = code;
      lens[sym] = len;
      code += 1;
    }
    code <<= 1;
  }
  return { codes: codes, lens: lens };
}

const HUFF_Y_DC = buildHuff(STD_DC_Y_NRCODES, STD_DC_Y_VALUES);
const HUFF_Y_AC = buildHuff(STD_AC_Y_NRCODES, STD_AC_Y_VALUES);
const HUFF_C_DC = buildHuff(STD_DC_C_NRCODES, STD_DC_C_VALUES);
const HUFF_C_AC = buildHuff(STD_AC_C_NRCODES, STD_AC_C_VALUES);

// Таблица категорий для амплитуд -2047..2047.
const BIT_CAT = new Uint8Array(4096);
const BIT_VAL = new Int32Array(4096);
for (let v = -2047; v <= 2047; v++) {
  let a = v < 0 ? -v : v;
  let bits = 0;
  while (a > 0) { bits += 1; a >>= 1; }
  BIT_CAT[v + 2048] = bits;
  BIT_VAL[v + 2048] = v < 0 ? v + ((1 << bits) - 1) : v;
}

// Предрасчёт косинусов 8x8 DCT (ортонормированный AAN-совместимый прямой DCT).
const COS8 = new Float64Array(64);
for (let u = 0; u < 8; u++) {
  const cu = u === 0 ? 1 / Math.SQRT2 : 1;
  for (let x = 0; x < 8; x++) {
    COS8[u * 8 + x] = 0.5 * cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
}

function fdct8x8(src, tmp, dst) {
  // По строкам
  for (let r = 0; r < 8; r++) {
    const r8 = r * 8;
    for (let u = 0; u < 8; u++) {
      const c8 = u * 8;
      let s = 0;
      for (let x = 0; x < 8; x++) s += src[r8 + x] * COS8[c8 + x];
      tmp[r8 + u] = s;
    }
  }
  // По столбцам
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      const c8 = v * 8;
      let s = 0;
      for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * COS8[c8 + y];
      dst[v * 8 + u] = s;
    }
  }
}

function encodeJpeg(rgba, w, h, quality) {
  const q = Math.max(1, Math.min(100, Math.round(quality || 85)));
  const sf = q < 50 ? Math.floor(5000 / q) : (200 - q * 2);
  const yQt = new Uint8Array(64);
  const cQt = new Uint8Array(64);
  const yInv = new Float64Array(64);
  const cInv = new Float64Array(64);
  for (let i = 0; i < 64; i++) {
    const yv = Math.max(1, Math.min(255, Math.floor((BASE_Y_QT[i] * sf + 50) / 100)));
    const cv = Math.max(1, Math.min(255, Math.floor((BASE_C_QT[i] * sf + 50) / 100)));
    yQt[ZIGZAG[i]] = yv;
    cQt[ZIGZAG[i]] = cv;
    yInv[i] = 1 / yv;
    cInv[i] = 1 / cv;
  }

  let cap = Math.max(16384, w * h * 2);
  let out = new Uint8Array(cap);
  let pos = 0;
  function ensure(extra) {
    if (pos + extra <= cap) return;
    while (pos + extra > cap) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(out.subarray(0, pos));
    out = next;
  }
  function pushByte(b) { ensure(2); out[pos++] = b & 255; }
  function pushWord(v) { ensure(2); out[pos++] = (v >> 8) & 255; out[pos++] = v & 255; }
  function pushArr(a) { ensure(a.length); out.set(a, pos); pos += a.length; }

  // Заголовок SOI + APP0 (JFIF)
  pushWord(0xffd8);
  pushWord(0xffe0);
  pushWord(16);
  pushArr([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

  // DQT (таблицы квантования Y и C)
  pushWord(0xffdb);
  pushWord(132);
  pushByte(0);
  pushArr(yQt);
  pushByte(1);
  pushArr(cQt);

  // SOF0 (базовый JPEG, 8 бит, 3 канала 4:4:4)
  pushWord(0xffc0);
  pushWord(17);
  pushByte(8);
  pushWord(h);
  pushWord(w);
  pushByte(3);
  pushArr([1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);

  // DHT (4 таблицы Хаффмана)
  function writeDht(id, nrcodes, values) {
    pushWord(0xffc4);
    pushWord(19 + values.length);
    pushByte(id);
    for (let i = 1; i <= 16; i++) pushByte(nrcodes[i]);
    pushArr(values);
  }
  writeDht(0x00, STD_DC_Y_NRCODES, STD_DC_Y_VALUES);
  writeDht(0x10, STD_AC_Y_NRCODES, STD_AC_Y_VALUES);
  writeDht(0x01, STD_DC_C_NRCODES, STD_DC_C_VALUES);
  writeDht(0x11, STD_AC_C_NRCODES, STD_AC_C_VALUES);

  // SOS
  pushWord(0xffda);
  pushWord(12);
  pushByte(3);
  pushArr([1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  // Битовый поток
  let bitBuf = 0, bitCnt = 0;
  function writeBits(val, len) {
    bitBuf = (bitBuf << len) | (val & ((1 << len) - 1));
    bitCnt += len;
    while (bitCnt >= 8) {
      bitCnt -= 8;
      const b = (bitBuf >>> bitCnt) & 255;
      ensure(2);
      out[pos++] = b;
      if (b === 0xff) out[pos++] = 0x00;
    }
  }

  const blkY = new Float64Array(64), blkCb = new Float64Array(64), blkCr = new Float64Array(64);
  const tmp = new Float64Array(64), dct = new Float64Array(64);
  const zz = new Int32Array(64);

  function encodeBlock(src, invQt, prevDc, hDc, hAc) {
    fdct8x8(src, tmp, dct);
    for (let i = 0; i < 64; i++) {
      const v = dct[i] * invQt[i];
      zz[ZIGZAG[i]] = v >= 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5);
    }
    const dc = zz[0];
    let diff = dc - prevDc;
    if (diff < -2047) diff = -2047;
    if (diff > 2047) diff = 2047;
    const cat = BIT_CAT[diff + 2048];
    writeBits(hDc.codes[cat], hDc.lens[cat]);
    if (cat) writeBits(BIT_VAL[diff + 2048], cat);

    let lastNz = 63;
    while (lastNz > 0 && zz[lastNz] === 0) lastNz -= 1;
    let zeroRun = 0;
    for (let i = 1; i <= lastNz; i++) {
      let v = zz[i];
      if (v === 0) {
        zeroRun += 1;
        if (zeroRun === 16) {
          writeBits(hAc.codes[0xf0], hAc.lens[0xf0]);
          zeroRun = 0;
        }
        continue;
      }
      if (v < -2047) v = -2047;
      if (v > 2047) v = 2047;
      const c = BIT_CAT[v + 2048];
      const sym = (zeroRun << 4) | c;
      writeBits(hAc.codes[sym], hAc.lens[sym]);
      writeBits(BIT_VAL[v + 2048], c);
      zeroRun = 0;
    }
    if (lastNz < 63) writeBits(hAc.codes[0x00], hAc.lens[0x00]);
    return dc;
  }

  let dcY = 0, dcCb = 0, dcCr = 0;
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      for (let dy = 0; dy < 8; dy++) {
        const sy = by + dy < h ? by + dy : h - 1;
        const row = sy * w;
        const dstRow = dy * 8;
        for (let dx = 0; dx < 8; dx++) {
          const sx = bx + dx < w ? bx + dx : w - 1;
          const o = (row + sx) * 4;
          const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
          blkY[dstRow + dx]  =  0.299 * r + 0.587 * g + 0.114 * b - 128;
          blkCb[dstRow + dx] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          blkCr[dstRow + dx] =  0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      dcY  = encodeBlock(blkY,  yInv, dcY,  HUFF_Y_DC, HUFF_Y_AC);
      dcCb = encodeBlock(blkCb, cInv, dcCb, HUFF_C_DC, HUFF_C_AC);
      dcCr = encodeBlock(blkCr, cInv, dcCr, HUFF_C_DC, HUFF_C_AC);
    }
  }
  if (bitCnt > 0) writeBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);
  pushWord(0xffd9); // EOI
  return Buffer.from(out.buffer, 0, pos);
}

function writeJpeg(file, rgba, w, h, quality) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodeJpeg(rgba, w, h, quality));
}

// ---------- Масштабирование ----------

// Усреднение по площади (точное, в два прохода: по горизонтали и по вертикали).
function resizeAreaRgba(rgba, w, h, outW, outH) {
  if (w === outW && h === outH) return new Uint8ClampedArray(rgba);
  const tmp = new Float32Array(outW * h * 3);
  const sxScale = w / outW;
  for (let ox = 0; ox < outW; ox++) {
    const x0 = ox * sxScale;
    const x1 = (ox + 1) * sxScale;
    const ix0 = Math.floor(x0);
    const ix1 = Math.min(w - 1, Math.ceil(x1) - 1);
    const invSpan = 1 / (x1 - x0);
    for (let y = 0; y < h; y++) {
      let r = 0, g = 0, b = 0;
      const row = y * w;
      for (let ix = ix0; ix <= ix1; ix++) {
        const a = ix > x0 ? ix : x0;
        const c = (ix + 1) < x1 ? (ix + 1) : x1;
        const wt = (c - a) * invSpan;
        if (wt <= 0) continue;
        const o = (row + ix) * 4;
        r += rgba[o] * wt;
        g += rgba[o + 1] * wt;
        b += rgba[o + 2] * wt;
      }
      const dst = (y * outW + ox) * 3;
      tmp[dst] = r; tmp[dst + 1] = g; tmp[dst + 2] = b;
    }
  }
  const out = new Uint8ClampedArray(outW * outH * 4);
  const syScale = h / outH;
  for (let oy = 0; oy < outH; oy++) {
    const y0 = oy * syScale;
    const y1 = (oy + 1) * syScale;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(h - 1, Math.ceil(y1) - 1);
    const invSpan = 1 / (y1 - y0);
    for (let ox = 0; ox < outW; ox++) {
      let r = 0, g = 0, b = 0;
      for (let iy = iy0; iy <= iy1; iy++) {
        const a = iy > y0 ? iy : y0;
        const c = (iy + 1) < y1 ? (iy + 1) : y1;
        const wt = (c - a) * invSpan;
        if (wt <= 0) continue;
        const src = (iy * outW + ox) * 3;
        r += tmp[src] * wt;
        g += tmp[src + 1] * wt;
        b += tmp[src + 2] * wt;
      }
      const d = (oy * outW + ox) * 4;
      out[d] = Math.round(r);
      out[d + 1] = Math.round(g);
      out[d + 2] = Math.round(b);
      out[d + 3] = 255;
    }
  }
  return out;
}

// Масштабирование маски классов ближайшим соседом (как в js/vision.js и docs/ai.md).
function resizeNearestMask(labels, w, h, outW, outH) {
  if (w === outW && h === outH) return new Uint8Array(labels);
  const out = new Uint8Array(outW * outH);
  const xMap = new Int32Array(outW);
  for (let x = 0; x < outW; x++) {
    let sx = Math.floor((x + 0.5) * w / outW);
    if (sx >= w) sx = w - 1;
    xMap[x] = sx;
  }
  for (let y = 0; y < outH; y++) {
    let sy = Math.floor((y + 0.5) * h / outH);
    if (sy >= h) sy = h - 1;
    const sRow = sy * w;
    const dRow = y * outW;
    for (let x = 0; x < outW; x++) out[dRow + x] = labels[sRow + xMap[x]];
  }
  return out;
}

module.exports = {
  readImage: readImage,
  readMaskPng: readMaskPng,
  decodePngBuffer: decodePngBuffer,
  encodeGrayPng: encodeGrayPng,
  writeGrayPng: writeGrayPng,
  encodeRgbaPng: encodeRgbaPng,
  writeRgbaPng: writeRgbaPng,
  encodeJpeg: encodeJpeg,
  writeJpeg: writeJpeg,
  resizeAreaRgba: resizeAreaRgba,
  resizeNearestMask: resizeNearestMask
};
