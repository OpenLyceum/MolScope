/**
 * parseCif.ts
 *
 * Small-molecule / inorganic CIF (Crystallographic Information File): cell
 * parameters, symmetry operators (`_symmetry_equiv_pos_as_xyz` or
 * `_space_group_symop_operation_xyz`) and fractional atom sites, packed into
 * `range` unit cells. Values with standard uncertainties such as `0.465(4)` are
 * read as 0.465. Only the first data block is used.
 */

import { cationCoordinationBySite } from "../Coordination.js";
import type { ElementData } from "../Elements.js";
import { elementForSymbol, elementFromLabel, isElementSymbol } from "../Elements.js";
import type { Vec3 } from "../Geometry.js";
import type { Atom, Structure, StructureWarning } from "../Structure.js";
import { buildStructure } from "../StructureBuilder.js";
import type { CellSite, SymmetryOperator } from "../UnitCell.js";
import { isValidCell, packCell, parseSymmetryOperator, UnitCell } from "../UnitCell.js";
import { makeAtom, StructureParseError } from "./makeAtom.js";

type CifBlock = {
  readonly items: Map<string, string>;
  readonly loops: { readonly tags: string[]; readonly rows: string[][] }[];
};

/** Splits a CIF line into tokens, honouring 'quoted' and "quoted" values. */
function tokenize(line: string): string[] {
  const tokens: string[] = [];
  const re = /'([^']*)'(?=\s|$)|"([^"]*)"(?=\s|$)|(\S+)/g;
  let match = re.exec(line);
  while (match !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
    match = re.exec(line);
  }
  return tokens;
}

/** Flatten lines into a token stream, folding ;-delimited text fields into one token. */
function flattenCifTokens(lines: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith(";")) {
      const parts = [line.slice(1)];
      i++;
      while (i < lines.length && !(lines[i] ?? "").startsWith(";")) {
        parts.push(lines[i] ?? "");
        i++;
      }
      values.push(parts.join("\n").trim());
      continue;
    }
    const stripped = line.replace(/(^|\s)#.*$/, "");
    values.push(...tokenize(stripped));
  }
  return values;
}

function readLoopTags(values: readonly string[], start: number): { tags: string[]; index: number } {
  const tags: string[] = [];
  let index = start;
  while (index < values.length && (values[index] ?? "").startsWith("_")) {
    tags.push((values[index] ?? "").toLowerCase());
    index++;
  }
  return { tags, index };
}

function readLoopValues(values: readonly string[], start: number): { flat: string[]; index: number } {
  const flat: string[] = [];
  let index = start;
  while (index < values.length) {
    const v = values[index] ?? "";
    const vl = v.toLowerCase();
    if (v.startsWith("_") || vl === "loop_" || vl.startsWith("data_")) {
      break;
    }
    flat.push(v);
    index++;
  }
  return { flat, index };
}

function rowsFromFlat(tags: readonly string[], flat: readonly string[]): string[][] {
  const rows: string[][] = [];
  if (tags.length === 0) {
    return rows;
  }
  for (let r = 0; r + tags.length <= flat.length; r += tags.length) {
    rows.push(flat.slice(r, r + tags.length) as string[]);
  }
  return rows;
}

function readLoop(
  values: readonly string[],
  start: number,
): {
  loop: CifBlock["loops"][number];
  index: number;
} {
  const { tags, index: afterTags } = readLoopTags(values, start);
  const { flat, index } = readLoopValues(values, afterTags);
  return { loop: { tags, rows: rowsFromFlat(tags, flat) }, index };
}

function consumeCifToken(
  values: readonly string[],
  index: number,
  blockCount: number,
  items: Map<string, string>,
  loops: CifBlock["loops"],
): { index: number; blockCount: number; stop: boolean } {
  const token = values[index] ?? "";
  const lower = token.toLowerCase();
  if (lower.startsWith("data_")) {
    const nextCount = blockCount + 1;
    if (nextCount > 1) {
      return { index, blockCount: nextCount, stop: true };
    }
    return { index: index + 1, blockCount: nextCount, stop: false };
  }
  if (lower === "loop_") {
    const { loop, index: next } = readLoop(values, index + 1);
    loops.push(loop);
    return { index: next, blockCount, stop: false };
  }
  if (token.startsWith("_")) {
    items.set(lower, values[index + 1] ?? "");
    return { index: index + 2, blockCount, stop: false };
  }
  return { index: index + 1, blockCount, stop: false };
}

function readCif(text: string): CifBlock {
  const items = new Map<string, string>();
  const loops: CifBlock["loops"] = [];
  const values = flattenCifTokens(text.split(/\r?\n/));

  let blockCount = 0;
  let index = 0;
  while (index < values.length) {
    const step = consumeCifToken(values, index, blockCount, items, loops);
    if (step.stop) {
      break;
    }
    index = step.index;
    blockCount = step.blockCount;
  }
  return { items, loops };
}

/** "0.465(4)" → 0.465; "." and "?" → NaN. */
function cifNumber(value: string | undefined): number {
  if (value === undefined || value === "." || value === "?") {
    return Number.NaN;
  }
  return Number(value.replace(/\(\d+\)$/, ""));
}

function findLoop(block: CifBlock, tag: string) {
  return block.loops.find((loop) => loop.tags.includes(tag)) ?? null;
}

type SiteData = { readonly element: ElementData; readonly label: string; readonly occupancy: number };

/** All values of a tag, whether the file writes it as a loop column or a single item. */
function tagValues(block: CifBlock, tag: string): string[] {
  const loop = findLoop(block, tag);
  if (loop) {
    const column = loop.tags.indexOf(tag);
    return loop.rows.map((row) => row[column] ?? "");
  }
  const item = block.items.get(tag);
  return item === undefined || item === "?" || item === "." ? [] : [item];
}

/** Elements the file names outside its site labels, which settle labels such as "FE1". */
function declaredElements(block: CifBlock): Set<ElementData> {
  const symbols = [...tagValues(block, "_atom_type_symbol"), ...tagValues(block, "_chemical_formula_sum")].flatMap(
    (text) => text.match(/[A-Za-z]+/g) ?? [],
  );
  return new Set(symbols.filter(isElementSymbol).map(elementForSymbol));
}

/** Symmetry operators, with a warning when some are unreadable or the file names a space group but lists none. */
function readSymmetry(
  block: CifBlock,
  spaceGroup: string,
): { operators: SymmetryOperator[]; warnings: StructureWarning[] } {
  const texts =
    ["_symmetry_equiv_pos_as_xyz", "_space_group_symop_operation_xyz"]
      .map((tag) => tagValues(block, tag))
      .find((values) => values.length > 0) ?? [];
  const operators = texts.map(parseSymmetryOperator).filter((op) => op !== null);
  const skipped = texts.length - operators.length;
  if (skipped > 0) {
    return { operators, warnings: [{ key: "symmetrySkipped", count: skipped }] };
  }
  const groupNumber = cifNumber(
    block.items.get("_space_group_it_number") ?? block.items.get("_symmetry_int_tables_number"),
  );
  const name = spaceGroup.replace(/\s/g, "").toUpperCase();
  const needsSymmetry = groupNumber > 1 || !["", "?", ".", "P1"].includes(name);
  return { operators, warnings: texts.length === 0 && needsSymmetry ? [{ key: "symmetryMissing" }] : [] };
}

export function parseCif(text: string, fallbackTitle: string, range: Vec3 = [1, 1, 1]): Structure {
  const block = readCif(text);
  const num = (tag: string) => cifNumber(block.items.get(tag));
  const parameters = {
    a: num("_cell_length_a"),
    b: num("_cell_length_b"),
    c: num("_cell_length_c"),
    alpha: num("_cell_angle_alpha"),
    beta: num("_cell_angle_beta"),
    gamma: num("_cell_angle_gamma"),
  };
  if (!isValidCell(parameters)) {
    throw new StructureParseError("cifCell");
  }
  const spaceGroup =
    block.items.get("_symmetry_space_group_name_h-m") ?? block.items.get("_space_group_name_h-m_alt") ?? "";
  const cell = new UnitCell(parameters, spaceGroup);

  const { operators, warnings } = readSymmetry(block, spaceGroup);
  const declared = declaredElements(block);

  const siteLoop = findLoop(block, "_atom_site_fract_x");
  if (!siteLoop) {
    throw new StructureParseError("cifSites");
  }
  const col = (tag: string) => siteLoop.tags.indexOf(tag);
  const [cLabel, cType, cx, cy, cz, cOcc] = [
    col("_atom_site_label"),
    col("_atom_site_type_symbol"),
    col("_atom_site_fract_x"),
    col("_atom_site_fract_y"),
    col("_atom_site_fract_z"),
    col("_atom_site_occupancy"),
  ];
  const sites: CellSite<SiteData>[] = [];
  for (const row of siteLoop.rows) {
    const label = row[cLabel] ?? row[cType] ?? "X";
    const typeSymbol = (row[cType] ?? "").replace(/[\d+-]+$/, "");
    const element = isElementSymbol(typeSymbol) ? elementForSymbol(typeSymbol) : elementFromLabel(label, declared);
    const occupancy = cOcc >= 0 ? cifNumber(row[cOcc]) : 1;
    const fractional: Vec3 = [cifNumber(row[cx]), cifNumber(row[cy]), cifNumber(row[cz])];
    if (!fractional.every(Number.isFinite)) {
      throw new StructureParseError("invalidCoordinates");
    }
    sites.push({
      fractional,
      data: { element, label, occupancy: Number.isFinite(occupancy) ? occupancy : 1 },
    });
  }

  const packed = packCell(sites, operators, range, cell);
  const toAtom = (data: SiteData, index: number) =>
    makeAtom({ element: data.element, serial: index + 1, name: data.label, occupancy: data.occupancy });
  const atoms: Atom[] = [];
  const positions = new Float64Array(3 * packed.length);
  packed.forEach((site, i) => {
    const p = cell.toCartesian(site.fractional);
    positions.set(p, 3 * i);
    atoms.push(toAtom(site.data, i));
  });
  const coordination = cationCoordinationBySite(sites, operators, cell, toAtom);

  const mineral = block.items.get("_chemical_name_mineral");
  const common = block.items.get("_chemical_name_common");
  const formula = block.items.get("_chemical_formula_sum");
  const title = [mineral ?? common, formula].filter((s) => s && s !== "?").join(" — ") || fallbackTitle;
  return buildStructure({
    title,
    format: "CIF",
    atoms,
    frames: [{ comment: title, positions, vibrations: null }],
    unitCell: cell,
    cellRange: range,
    crystal: true,
    cationCoordination: Int32Array.from(packed, (site) => coordination.get(site.data) ?? 0),
    warnings,
  });
}
