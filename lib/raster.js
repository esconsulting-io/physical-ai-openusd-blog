// A tiny anti-aliased 2D rasterizer: enough to draw maps, routes, labels and
// panels into an RGB buffer that lib/png.js turns into a PNG.
import FONTS from "./font-data.js";
import { fromBase64 } from "./util.js";

export const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const fontCache = {};
function font(name) {
  if (!fontCache[name]) {
    const f = FONTS[name];
    if (!f) throw new Error(`unknown font ${name}; have ${Object.keys(FONTS).join(", ")}`);
    fontCache[name] = { ...f, bytes: fromBase64(f.data) };
  }
  return fontCache[name];
}

export class Canvas {
  constructor(width, height, background = [255, 255, 255]) {
    this.w = width;
    this.h = height;
    this.px = new Uint8ClampedArray(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      this.px[3 * i] = background[0];
      this.px[3 * i + 1] = background[1];
      this.px[3 * i + 2] = background[2];
    }
  }

  /** Blend colour c at pixel (x, y) with coverage a in [0, 1]. */
  blend(x, y, c, a) {
    if (a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = 3 * (y * this.w + x);
    if (a >= 1) {
      this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
      return;
    }
    this.px[i] += (c[0] - this.px[i]) * a;
    this.px[i + 1] += (c[1] - this.px[i + 1]) * a;
    this.px[i + 2] += (c[2] - this.px[i + 2]) * a;
  }

  set(x, y, c) {
    const i = 3 * (y * this.w + x);
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
  }

  get(x, y) {
    const i = 3 * (y * this.w + x);
    return [this.px[i], this.px[i + 1], this.px[i + 2]];
  }

  fillRect(x, y, w, h, c, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      const cy = Math.min(yy + 1, y + h) - Math.max(yy, y);
      for (let xx = x0; xx < x1; xx++) {
        const cx = Math.min(xx + 1, x + w) - Math.max(xx, x);
        this.blend(xx, yy, c, alpha * Math.max(0, cx) * Math.max(0, cy));
      }
    }
  }

  /** Draw a coverage function f(px, py) -> [0, 1] over a bounding box. */
  shade(x0, y0, x1, y1, c, alpha, f) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(this.w - 1, Math.ceil(x1)); y1 = Math.min(this.h - 1, Math.ceil(y1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const a = f(x + 0.5, y + 0.5);
      if (a > 0) this.blend(x, y, c, a * alpha);
    }
  }

  /** Rounded rectangle (filled), optional border. */
  roundRect(x, y, w, h, r, fill, { alpha = 1, stroke = null, strokeWidth = 1 } = {}) {
    const cx = x + w / 2, cy = y + h / 2, hw = w / 2, hh = h / 2;
    const sd = (px, py) => {
      const qx = Math.abs(px - cx) - hw + r, qy = Math.abs(py - cy) - hh + r;
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    };
    if (fill) this.shade(x - 1, y - 1, x + w + 1, y + h + 1, fill, alpha, (px, py) => Math.min(1, Math.max(0, 0.5 - sd(px, py))));
    if (stroke) this.shade(x - 1, y - 1, x + w + 1, y + h + 1, stroke, 1, (px, py) => Math.min(1, Math.max(0, strokeWidth / 2 + 0.5 - Math.abs(sd(px, py) + strokeWidth / 2))));
  }

  circle(cx, cy, r, fill, alpha = 1) {
    this.shade(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1, fill, alpha, (px, py) => Math.min(1, Math.max(0, r + 0.5 - Math.hypot(px - cx, py - cy))));
  }

  ring(cx, cy, r, width, c, alpha = 1) {
    this.shade(cx - r - width, cy - r - width, cx + r + width, cy + r + width, c, alpha, (px, py) =>
      Math.min(1, Math.max(0, width / 2 + 0.5 - Math.abs(Math.hypot(px - cx, py - cy) - r))));
  }

  /** Filled polygon, 4x4 supersampled. pts: [[x, y], ...] */
  fillPoly(pts, c, alpha = 1) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const inside = (px, py) => {
      let s = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) s = !s;
      }
      return s;
    };
    this.shade(x0 - 1, y0 - 1, x1 + 1, y1 + 1, c, alpha, (px, py) => {
      let n = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(px - 0.5 + (sx + 0.5) / 4, py - 0.5 + (sy + 0.5) / 4)) n++;
      return n / 16;
    });
  }

  /**
   * Stroke a polyline with round joins. Coverage is accumulated as a max in a
   * mask first, so overlapping segments of a translucent line don't darken.
   * dash: [on, off] in pixels.
   */
  stroke(pts, width, c, { alpha = 1, dash = null } = {}) {
    if (pts.length < 2) return;
    const segs = dash ? dashed(pts, dash[0], dash[1]) : [pts];
    const hw = width / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of segs) for (const [x, y] of s) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 = Math.max(0, Math.floor(x0 - hw - 1)); y0 = Math.max(0, Math.floor(y0 - hw - 1));
    x1 = Math.min(this.w - 1, Math.ceil(x1 + hw + 1)); y1 = Math.min(this.h - 1, Math.ceil(y1 + hw + 1));
    if (x1 < x0 || y1 < y0) return;
    const mw = x1 - x0 + 1, mh = y1 - y0 + 1;
    const mask = new Float32Array(mw * mh);
    for (const s of segs) {
      for (let i = 0; i + 1 < s.length; i++) {
        const [ax, ay] = s[i], [bx, by] = s[i + 1];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
        const sx0 = Math.max(x0, Math.floor(Math.min(ax, bx) - hw - 1)), sx1 = Math.min(x1, Math.ceil(Math.max(ax, bx) + hw + 1));
        const sy0 = Math.max(y0, Math.floor(Math.min(ay, by) - hw - 1)), sy1 = Math.min(y1, Math.ceil(Math.max(ay, by) + hw + 1));
        for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
          const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
          const a = Math.min(1, Math.max(0, hw + 0.5 - d));
          const mi = (y - y0) * mw + (x - x0);
          if (a > mask[mi]) mask[mi] = a;
        }
      }
    }
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const a = mask[y * mw + x];
      if (a > 0) this.blend(x + x0, y + y0, c, a * alpha);
    }
  }

  /** Arrowhead at (x, y) pointing along angle (radians). */
  arrow(x, y, angle, size, c, alpha = 1) {
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const p = (u, v) => [x + u * ca - v * sa, y + u * sa + v * ca];
    this.fillPoly([p(size * 0.6, 0), p(-size * 0.5, size * 0.55), p(-size * 0.2, 0), p(-size * 0.5, -size * 0.55)], c, alpha);
  }

  measure(text, fontName) {
    const f = font(fontName);
    let w = 0;
    for (const ch of text) w += (f.glyphs[ch] ?? f.glyphs["?"])[0];
    return w;
  }

  lineHeight(fontName) {
    const f = font(fontName);
    return f.ascent + f.descent;
  }

  /** Draw text with its top-left (align "left"), top-centre or top-right at (x, y). */
  text(x, y, text, fontName, c, { align = "left", alpha = 1 } = {}) {
    const f = font(fontName);
    const width = this.measure(text, fontName);
    let pen = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
    for (const ch of text) {
      const g = f.glyphs[ch] ?? f.glyphs["?"];
      const [adv, xo, yo, gw, gh, off] = g;
      const ox = Math.round(pen + xo), oy = Math.round(y + yo);
      for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
        const a = f.bytes[off + gy * gw + gx];
        if (a) this.blend(ox + gx, oy + gy, c, (a / 255) * alpha);
      }
      pen += adv;
    }
    return width;
  }

  /** Text on a rounded "pill" background, for map callouts. Returns its box. */
  label(x, y, text, fontName, fg, bg, { align = "left", pad = 6, alpha = 0.92, border = null } = {}) {
    const w = this.measure(text, fontName) + pad * 2;
    const h = this.lineHeight(fontName) + pad;
    const lx = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
    this.roundRect(lx, y, w, h, Math.min(8, h / 2), bg, { alpha, stroke: border, strokeWidth: 1.5 });
    this.text(lx + pad, y + pad / 2, text, fontName, fg);
    return { x: lx, y, w, h };
  }
}

/** Split a polyline into dash pieces. */
function dashed(pts, on, off) {
  const out = [];
  let cur = [pts[0]];
  let drawing = true;
  let left = on;
  for (let i = 0; i + 1 < pts.length; i++) {
    let [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    let segLen = Math.hypot(bx - ax, by - ay);
    while (segLen > 1e-9) {
      const step = Math.min(left, segLen);
      const t = step / segLen;
      const nx = ax + (bx - ax) * t, ny = ay + (by - ay) * t;
      if (drawing) cur.push([nx, ny]);
      left -= step;
      segLen -= step;
      ax = nx; ay = ny;
      if (left <= 1e-9) {
        if (drawing && cur.length > 1) out.push(cur);
        drawing = !drawing;
        left = drawing ? on : off;
        cur = [[ax, ay]];
      }
    }
  }
  if (drawing && cur.length > 1) out.push(cur);
  return out;
}
