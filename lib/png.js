// A small PNG encoder for SugarBun (which has no CompressionStream).
//
// RGB, 8 bits per channel. Each row gets the PNG filter that minimises the sum
// of absolute values, and the image data is compressed with deflate using
// LZ77 (hash chains, 32 KiB window) and the fixed Huffman code. Maps with
// large flat areas come out tens of times smaller than raw pixels.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, start, end, crc = 0xffffffff) {
  for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return crc;
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class BitWriter {
  constructor(size) {
    this.buf = new Uint8Array(size);
    this.pos = 0;
    this.bit = 0;
    this.acc = 0;
  }
  grow(n) {
    if (this.pos + n < this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n + 1024));
    b.set(this.buf.subarray(0, this.pos));
    this.buf = b;
  }
  // LSB-first bits, as deflate wants for everything but Huffman codes.
  bits(value, count) {
    this.acc |= value << this.bit;
    this.bit += count;
    while (this.bit >= 8) {
      this.grow(1);
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.bit -= 8;
    }
  }
  // Huffman codes go MSB-first: reverse them.
  code(code, len) {
    let r = 0;
    for (let i = 0; i < len; i++) r = (r << 1) | ((code >> i) & 1);
    this.bits(r, len);
  }
  flush() {
    if (this.bit > 0) { this.grow(1); this.buf[this.pos++] = this.acc & 255; }
    this.acc = 0; this.bit = 0;
    return this.buf.subarray(0, this.pos);
  }
}

// Fixed Huffman literal/length code.
function writeLit(w, v) {
  if (v < 144) w.code(0x30 + v, 8);
  else if (v < 256) w.code(0x190 + v - 144, 9);
  else if (v < 280) w.code(v - 256, 7);
  else w.code(0xc0 + v - 280, 8);
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

const LEN_CODE = new Uint16Array(259);
for (let c = 0; c < 29; c++) {
  for (let l = LEN_BASE[c]; l < LEN_BASE[c] + (1 << LEN_EXTRA[c]) && l <= 258; l++) LEN_CODE[l] = c;
}
LEN_CODE[258] = 28;

function distCode(d) {
  let lo = 0, hi = 29;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (DIST_BASE[mid] <= d) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** zlib stream (deflate, fixed Huffman, LZ77). */
export function zlibCompress(data) {
  const w = new BitWriter(Math.max(1024, data.length >> 2));
  w.bits(0x78, 8);
  w.bits(0x01, 8);
  w.bits(1, 1); // final block
  w.bits(1, 2); // fixed Huffman
  const HASH = 1 << 15, WIN = 32768, MAXCHAIN = 32;
  const head = new Int32Array(HASH).fill(-1);
  const prev = new Int32Array(WIN);
  const n = data.length;
  const hashAt = (i) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & (HASH - 1);
  const insert = (i) => {
    if (i + 2 >= n) return;
    const hv = hashAt(i);
    prev[i & (WIN - 1)] = head[hv];
    head[hv] = i;
  };
  let i = 0;
  while (i < n) {
    let bestLen = 0, bestDist = 0;
    if (i + 2 < n) {
      let cand = head[hashAt(i)];
      let chain = 0;
      const maxLen = Math.min(258, n - i);
      while (cand >= 0 && i - cand <= WIN && chain++ < MAXCHAIN) {
        if (data[cand + bestLen] === data[i + bestLen]) {
          let l = 0;
          while (l < maxLen && data[cand + l] === data[i + l]) l++;
          if (l > bestLen) { bestLen = l; bestDist = i - cand; if (l === maxLen) break; }
        }
        const p = prev[cand & (WIN - 1)];
        if (p >= cand) break;
        cand = p;
      }
    }
    if (bestLen >= 3) {
      const lc = LEN_CODE[bestLen];
      writeLit(w, 257 + lc);
      if (LEN_EXTRA[lc]) w.bits(bestLen - LEN_BASE[lc], LEN_EXTRA[lc]);
      const dc = distCode(bestDist);
      w.code(dc, 5);
      if (DIST_EXTRA[dc]) w.bits(bestDist - DIST_BASE[dc], DIST_EXTRA[dc]);
      // Index only the first few positions of long runs: fast, nearly as small.
      const lim = Math.min(bestLen, 16);
      for (let k = 0; k < lim; k++) insert(i + k);
      i += bestLen;
    } else {
      writeLit(w, data[i]);
      insert(i);
      i++;
    }
  }
  writeLit(w, 256);
  const body = w.flush();
  const out = new Uint8Array(body.length + 4);
  out.set(body);
  const a = adler32(data);
  out[body.length] = a >>> 24; out[body.length + 1] = (a >>> 16) & 255;
  out[body.length + 2] = (a >>> 8) & 255; out[body.length + 3] = a & 255;
  return out;
}

function filterRows(rgb, width, height) {
  const stride = width * 3;
  const out = new Uint8Array((stride + 1) * height);
  const cand = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const up = y > 0 ? row - stride : -1;
    let best = 0, bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f];
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const v = rgb[row + x];
        const a = x >= 3 ? rgb[row + x - 3] : 0;
        const b = up >= 0 ? rgb[up + x] : 0;
        const cc = up >= 0 && x >= 3 ? rgb[up + x - 3] : 0;
        let r;
        if (f === 0) r = v;
        else if (f === 1) r = v - a;
        else if (f === 2) r = v - b;
        else if (f === 3) r = v - ((a + b) >> 1);
        else {
          const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
          r = v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : cc);
        }
        r &= 255;
        c[x] = r;
        score += r < 128 ? r : 256 - r;
      }
      if (score < bestScore) { bestScore = score; best = f; }
    }
    const o = y * (stride + 1);
    out[o] = best;
    out.set(cand[best], o + 1);
  }
  return out;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const len = data.length;
  out[0] = len >>> 24; out[1] = (len >>> 16) & 255; out[2] = (len >>> 8) & 255; out[3] = len & 255;
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = (crc32(out, 4, 8 + len) ^ 0xffffffff) >>> 0;
  out[8 + len] = crc >>> 24; out[9 + len] = (crc >>> 16) & 255;
  out[10 + len] = (crc >>> 8) & 255; out[11 + len] = crc & 255;
  return out;
}

/** Encode an RGB image (Uint8Array of width*height*3) as PNG bytes. */
export function encodePNG(width, height, rgb) {
  const ihdr = new Uint8Array(13);
  ihdr[0] = width >>> 24; ihdr[1] = (width >>> 16) & 255; ihdr[2] = (width >>> 8) & 255; ihdr[3] = width & 255;
  ihdr[4] = height >>> 24; ihdr[5] = (height >>> 16) & 255; ihdr[6] = (height >>> 8) & 255; ihdr[7] = height & 255;
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlibCompress(filterRows(rgb, width, height));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
