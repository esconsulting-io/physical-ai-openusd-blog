// Top-down warehouse map rendering shared by the image scripts.
import { hex, mix } from "./raster.js";

export const PALETTE = {
  floor: hex("#f1eee6"),
  floorGrid: hex("#ddd8cc"),
  structure: hex("#5b6470"),
  rack: hex("#4f74a8"),
  box: hex("#c99a62"),
  pallet: hex("#9c7a52"),
  forklift: hex("#e07a2e"),
  prop: hex("#8fa197"),
  tape: hex("#e9c13b"),
  ink: hex("#20242b"),
  muted: hex("#6b7280"),
  panel: hex("#ffffff"),
  panelLine: hex("#d9d4c7"),
  teal: hex("#0e9f8e"),
  amber: hex("#f0a020"),
  red: hex("#d64045"),
  blue: hex("#4a78b8"),
  grey: hex("#8a8f99"),
  halo: hex("#e8b4a8"),
};

const KIND_COLOR = [PALETTE.floor, PALETTE.structure, PALETTE.rack, PALETTE.box, PALETTE.pallet, PALETTE.forklift, PALETTE.prop, PALETTE.tape];

/**
 * A mapping from world metres (Z-up, x east, y north) to canvas pixels.
 * The region [x0, x1] x [y0, y1] is drawn at `scale` px/m with its top-left
 * at (ox, oy).
 */
export function makeView({ x0, y0, x1, y1 }, scale, ox, oy) {
  return {
    x0, y0, x1, y1, scale, ox, oy,
    width: (x1 - x0) * scale,
    height: (y1 - y0) * scale,
    px: (x, y) => [ox + (x - x0) * scale, oy + (y1 - y) * scale],
    world: (px, py) => [x0 + (px - ox) / scale, y1 - (py - oy) / scale],
  };
}

/**
 * Paint the floor map into the view: each pixel takes the colour of what is
 * on top in its grid cell, shaded by height, with outlines where height
 * changes and a soft shadow to the south-east of tall things.
 * opts.fade (0..1) washes the map out so overlays stand out.
 * opts.highlight: Set of grid cells to keep at full strength.
 */
export function drawBaseMap(canvas, grid, view, { fade = 0, gridLines = true } = {}) {
  const { w, h, res, x0: gx0, y0: gy0, height, kind } = grid;
  const px0 = Math.max(0, Math.floor(view.ox)), py0 = Math.max(0, Math.floor(view.oy));
  const px1 = Math.min(canvas.w, Math.ceil(view.ox + view.width)), py1 = Math.min(canvas.h, Math.ceil(view.oy + view.height));
  const cellAt = (x, y) => {
    const cx = Math.floor((x - gx0) / res), cy = Math.floor((y - gy0) / res);
    return cx < 0 || cy < 0 || cx >= w || cy >= h ? -1 : cy * w + cx;
  };
  const shadow = Math.max(1, Math.round(0.25 / res)); // 25 cm shadow offset
  for (let py = py0; py < py1; py++) {
    for (let px = px0; px < px1; px++) {
      const [x, y] = view.world(px + 0.5, py + 0.5);
      const c = cellAt(x, y);
      let col = PALETTE.floor;
      if (c >= 0) {
        const hd = height[c];
        const k = kind[c];
        if (hd > 0 || k === 7) {
          col = KIND_COLOR[k];
          if (hd > 0) col = mix(col, [255, 255, 255], Math.min(0.35, (hd / 70) * 0.35) - 0.08);
        } else {
          // Floor: darken in the shadow of something taller to the north-west.
          const cx = c % w, cy = Math.floor(c / w);
          let sh = 0;
          for (let s = 1; s <= shadow * 3; s++) {
            const n = (cy + s) * w + (cx - s);
            if (cx - s >= 0 && cy + s < h && height[n] > s * 3) { sh = 1 - s / (shadow * 3 + 1); break; }
          }
          if (sh) col = mix(col, [120, 115, 105], 0.28 * sh);
        }
        // Outline where height jumps.
        const cx = c % w, cy = Math.floor(c / w);
        if (cx > 0 && cy > 0 && cx < w - 1 && cy < h - 1) {
          const d = Math.max(Math.abs(hd - height[c + 1]), Math.abs(hd - height[c - 1]), Math.abs(hd - height[c + w]), Math.abs(hd - height[c - w]));
          if (d > 2) col = mix(col, [30, 34, 40], Math.min(0.45, d / 40));
        }
      }
      if (fade) col = mix(col, [250, 249, 245], fade);
      canvas.set(px, py, col);
    }
  }
  if (gridLines) {
    // 10 m grid, faint, drawn over floor only.
    for (let gx = Math.ceil(view.x0 / 10) * 10; gx <= view.x1; gx += 10) {
      const [px] = view.px(gx, 0);
      for (let py = py0; py < py1; py++) {
        const [, y] = view.world(px, py + 0.5);
        const c = cellAt(gx, y);
        if (c >= 0 && height[c] === 0) canvas.blend(Math.round(px), py, PALETTE.floorGrid, 0.8);
      }
    }
    for (let gy = Math.ceil(view.y0 / 10) * 10; gy <= view.y1; gy += 10) {
      const [, py] = view.px(0, gy);
      for (let px = px0; px < px1; px++) {
        const [x] = view.world(px + 0.5, py);
        const c = cellAt(x, gy);
        if (c >= 0 && height[c] === 0) canvas.blend(px, Math.round(py), PALETTE.floorGrid, 0.8);
      }
    }
  }
}

/** Oriented rectangle corners in pixels (centre/length/width/heading in metres). */
export function rectPx(view, cx, cy, length, width, heading) {
  const cu = Math.cos(heading), su = Math.sin(heading);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => view.px(cx + (a * length * cu) / 2 - (b * width * su) / 2, cy + (a * length * su) / 2 + (b * width * cu) / 2));
}

/** AABB outline in pixels. */
export function aabbPx(view, b) {
  const [ax, ay] = view.px(b[0], b[4]);
  const [bx, by] = view.px(b[3], b[1]);
  return { x: ax, y: ay, w: bx - ax, h: by - ay };
}

/** Scale bar: `metres` long, label underneath. */
export function scaleBar(canvas, view, x, y, metres = 10) {
  const len = metres * view.scale;
  canvas.fillRect(x, y, len, 6, PALETTE.ink);
  canvas.fillRect(x + len / 2, y, len / 2, 6, [255, 255, 255]);
  canvas.roundRect(x, y, len, 6, 0, null, { stroke: PALETTE.ink, strokeWidth: 1.5 });
  canvas.text(x, y + 12, "0", "r16", PALETTE.ink);
  canvas.text(x + len, y + 12, `${metres} m`, "r16", PALETTE.ink, { align: "center" });
}

/** North arrow (the stage is Z-up with +y as north). */
export function northArrow(canvas, x, y, size = 34) {
  canvas.fillPoly([[x, y - size / 2], [x + size / 3, y + size / 2], [x, y + size / 4], [x - size / 3, y + size / 2]], PALETTE.ink);
  canvas.text(x, y + size / 2 + 4, "N (+y)", "r16", PALETTE.ink, { align: "center" });
}

/** Legend rows: [{ draw(canvas, x, y), text }] */
export function legend(canvas, x, y, rows, { font = "r16", rowH = 28 } = {}) {
  for (const [i, r] of rows.entries()) {
    r.draw(canvas, x, y + i * rowH + rowH / 2);
    canvas.text(x + 40, y + i * rowH + (rowH - canvas.lineHeight(font)) / 2, r.text, font, PALETTE.ink);
  }
  return rows.length * rowH;
}
