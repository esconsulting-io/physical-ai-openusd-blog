// What boxes are stocked in the warehouse?
//
//   make stock  -> out/stock-list.json  one row per box type, with counts by zone
//                  out/stock-list.csv   the same, for a spreadsheet
//                  out/stock-list.md    a Markdown table of the top types
//                  out/stock-boxes.csv  every placed box: prim path, type, mass, position
//
// A "box" is a placed catalog asset labelled Box or Cardboard Box, or with a
// box-like asset name (box sealing tape excluded). Masses are catalog masses.
import { loadIndex, centerOf } from "../lib/index.js";
import { writeJson, writeText, round } from "../lib/util.js";

export default function (args: { top?: number } = {}) {
  const index = loadIndex();
  const boxes = index.assets.filter((a: any) => a.box);
  const zones = [...new Set(boxes.map((b: any) => b.zone))].sort() as string[];
  const types = new Map<string, any>();
  for (const b of boxes) {
    const name = b.name.replace(/_physics$/, "");
    let t = types.get(name);
    if (!t) {
      t = { type: name, label: b.label, qcode: b.qcode, unitMass: b.mass, count: 0, totalMass: 0, byZone: Object.fromEntries(zones.map((z) => [z, 0])) };
      types.set(name, t);
    }
    t.count++;
    t.totalMass += b.mass ?? 0;
    t.byZone[b.zone]++;
  }
  const rows = [...types.values()]
    .map((t) => ({ ...t, totalMass: round(t.totalMass, 1) }))
    .sort((a, z) => z.count - a.count || (z.unitMass ?? 0) - (a.unitMass ?? 0));
  const totalMass = round(rows.reduce((s, r) => s + r.totalMass, 0), 1);

  const summary = {
    question: "What boxes are stocked in the warehouse?",
    boxes: boxes.length,
    types: rows.length,
    totalMass,
    massSource: "dataset CSV catalog",
    rule: "catalog label Box or Cardboard Box, or a box-like asset name; box sealing tape excluded",
    byZone: Object.fromEntries(zones.map((z) => [z, boxes.filter((b: any) => b.zone === z).length])),
    rows,
  };
  writeJson("out/stock-list.json", summary);

  const csvEsc = (v: any) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  writeText("out/stock-list.csv", [
    ["type", "label", "qcode", "unit_mass_kg", "count", "total_mass_kg", ...zones].join(","),
    ...rows.map((r) => [r.type, r.label, r.qcode, r.unitMass ?? "", r.count, r.totalMass, ...zones.map((z) => r.byZone[z])].map(csvEsc).join(",")),
  ].join("\n") + "\n");

  writeText("out/stock-boxes.csv", [
    "prim_path,type,mass_kg,zone,x,y,z",
    ...boxes.map((b: any) => {
      const [x, y, z] = centerOf(b);
      return [b.path, b.name.replace(/_physics$/, ""), b.mass ?? "", b.zone, round(x), round(y), round(b.aabb[2])].map(csvEsc).join(",");
    }),
  ].join("\n") + "\n");

  const top = args.top ?? 15;
  const short = (z: string) => z.replace(/_/g, " ").replace("Unloading Staging Zone", "Unloading/Staging").replace("Warehouse Metro Racks", "Metro Racks");
  const md = [
    `# Warehouse stock list`,
    ``,
    `${boxes.length.toLocaleString("en-US")} boxes of ${rows.length} types, ${totalMass.toLocaleString("en-US")} kg in all (catalog masses). Top ${top} types by count:`,
    ``,
    `| Box type | Label | kg each | Count | kg total | ${zones.map(short).join(" | ")} |`,
    `|---|---|--:|--:|--:|${zones.map(() => "--:").join("|")}|`,
    ...rows.slice(0, top).map((r) => `| \`${r.type}\` | ${r.label} | ${r.unitMass ?? "–"} | ${r.count} | ${r.totalMass} | ${zones.map((z) => r.byZone[z] || "·").join(" | ")} |`),
    ``,
    `Full list: \`out/stock-list.csv\`. Every box with its prim path and position: \`out/stock-boxes.csv\`.`,
    ``,
  ].join("\n");
  writeText("out/stock-list.md", md);

  return {
    boxes: summary.boxes,
    types: summary.types,
    totalMass,
    byZone: summary.byZone,
    top5: rows.slice(0, 5).map((r) => `${r.count} × ${r.type} (${r.unitMass} kg)`),
    wrote: ["out/stock-list.json", "out/stock-list.csv", "out/stock-list.md", "out/stock-boxes.csv"],
  };
}
