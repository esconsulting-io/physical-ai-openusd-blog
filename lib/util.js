// Small helpers shared by the scripts.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(bytes) {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + "=";
  }
  return out;
}

export function fromBase64(text) {
  const lut = new Uint8Array(128);
  for (let i = 0; i < 64; i++) lut[B64.charCodeAt(i)] = i;
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (lut[clean.charCodeAt(i)] << 18) |
      (lut[clean.charCodeAt(i + 1)] << 12) |
      ((lut[clean.charCodeAt(i + 2)] ?? 0) << 6) |
      (lut[clean.charCodeAt(i + 3)] ?? 0);
    out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Create the parent directory of `path` (under an --allow-write grant). */
export function ensureDir(path) {
  const dir = path.split("/").slice(0, -1).join("/");
  if (dir) sugarbun.mkdir(dir, { recursive: true });
}

export function writeJson(path, value) {
  ensureDir(path);
  sugarbun.writeText(path, JSON.stringify(value, null, 2) + "\n", { mode: "overwrite" });
}

export function writeFile(path, bytes) {
  ensureDir(path);
  sugarbun.writeBytes(path, bytes, { mode: "overwrite" });
}

export function writeText(path, text) {
  ensureDir(path);
  sugarbun.writeText(path, text, { mode: "overwrite" });
}

export const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/** Short, readable form of a long prim path for labels. */
export function shortPath(path, keep = 2) {
  const parts = path.split("/").filter(Boolean);
  return parts.length <= keep + 1 ? path : `${parts[1]}/…/${parts.slice(-keep).join("/")}`;
}
