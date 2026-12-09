// The dataset's CSV catalog: one row per asset type, with a label, a Wikidata
// Q-code and an approximate mass in kg. The stage itself authors no mass, so
// every weight in this repo comes from here.

/** Asset-type key shared by catalog rows and placed prims: lowercase, no `_physics`, no trailing `_NN`. */
export function assetKey(name) {
  return name
    .replace(/\.usda?$/i, "")
    .replace(/_physics$/i, "")
    .replace(/_\d+$/, "")
    .toLowerCase();
}

/** Parse a simple CSV (the catalog has no quoted fields; quotes are handled anyway). */
export function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') quoted = false;
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { cells.push(cur); cur = ""; }
      else cur += c;
    }
    cells.push(cur);
    rows.push(cells);
  }
  const [header, ...body] = rows;
  return body.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
}

/** Load the catalog as a Map from asset key to { name, label, qcode, mass, classification, path }. */
export function loadCatalog(csvPath = "data/warehouse/physical_ai_simready_warehouse_01.csv") {
  const map = new Map();
  for (const r of parseCsv(sugarbun.readText(csvPath))) {
    const key = assetKey(r.asset_name);
    if (map.has(key)) continue;
    map.set(key, {
      name: r.asset_name,
      label: r.label,
      qcode: r.q_code,
      mass: r.mass === "" ? null : Number(r.mass),
      classification: r.classification,
      path: r.relative_path,
    });
  }
  return map;
}

/**
 * What counts as a box: catalog label "Box" or "Cardboard Box", or a box-like
 * asset name. "Box Sealing Tape" is tape, not a box.
 */
export function isBox(entry) {
  if (/tape/i.test(entry.label)) return false;
  return /^(cardboard )?box$/i.test(entry.label.trim()) || /box|carton/i.test(entry.name);
}
