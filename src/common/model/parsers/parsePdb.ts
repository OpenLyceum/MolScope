/**
 * parsePdb.ts
 *
 * Protein Data Bank format: ATOM/HETATM coordinates (first alternate location
 * only), HELIX/SHEET secondary structure, CONECT bonds for ligands, CRYST1 cell,
 * and MODEL/ENDMDL ensembles (frames; models listing other atoms are skipped with a warning).
 */

import type { ElementData } from "../Elements.js";
import { elementForSymbol, elementFromLabel, isElementSymbol } from "../Elements.js";
import type { Atom, Bond, Frame, Structure } from "../Structure.js";
import { SecondaryStructure } from "../Structure.js";
import type { StructureRange } from "../StructureBuilder.js";
import { AMINO_ACIDS, buildStructure, NUCLEOTIDES } from "../StructureBuilder.js";
import { isValidCell, UnitCell } from "../UnitCell.js";
import { makeAtom, parseCoordinate, StructureParseError } from "./makeAtom.js";

type PdbModel = { readonly atoms: Atom[]; readonly positions: number[] };

type PdbParseState = {
  atoms: Atom[];
  ranges: StructureRange[];
  conect: [number, number][];
  frames: Frame[];
  current: PdbModel;
  skippedModels: number;
  title: string;
  header: string;
  unitCell: UnitCell | null;
};

/** Models are frames of one structure only when they list the same atoms in the same order. */
function hasSameAtoms(first: readonly Atom[], next: readonly Atom[]): boolean {
  return (
    first.length === next.length &&
    first.every((atom, i) => {
      const other = next[i];
      return (
        atom.element === other?.element &&
        atom.name === other.name &&
        atom.residueName === other.residueName &&
        atom.residueNumber === other.residueNumber &&
        atom.insertionCode === other.insertionCode &&
        atom.chain === other.chain
      );
    })
  );
}

function closeModel(state: PdbParseState): void {
  const { atoms, positions } = state.current;
  if (atoms.length === 0) {
    return;
  }
  state.current = { atoms: [], positions: [] };
  if (state.frames.length === 0) {
    state.atoms = atoms;
  } else if (!hasSameAtoms(state.atoms, atoms)) {
    state.skippedModels++;
    return;
  }
  state.frames.push({
    comment: `Model ${state.frames.length + 1}`,
    positions: Float64Array.from(positions),
    vibrations: null,
  });
}

/** First alternate location only (blank, A, or 1). */
function isPrimaryAltLoc(altLoc: string): boolean {
  return altLoc === " " || altLoc === "A" || altLoc === "1";
}

/**
 * Element of an atom whose element columns are blank. The symbol is right-justified in columns 13–14, so
 * "FE  " is iron while " CA " is a carbon. Four-character names also start in column 13 ("HG11", "HO5'",
 * "CAA1"): those, and misaligned standard residues, take their first letter.
 */
function elementFromAtomName(field: string, residueName: string): ElementData {
  const residue = residueName.toUpperCase();
  const isStandard = AMINO_ACIDS.has(residue) || NUCLEOTIDES.has(residue);
  const twoLetters = /^([A-Za-z]{2})(?![A-Za-z])/.exec(field)?.[1];
  const isLongHydrogen = field.startsWith("H") && field.trim().length === 4;
  if (twoLetters && !isStandard && !isLongHydrogen && isElementSymbol(twoLetters)) {
    return elementForSymbol(twoLetters);
  }
  // Selenomethionine and selenocysteine are the standard residues with a two-letter element.
  return field.trim() === "SE" ? elementForSymbol("SE") : elementFromLabel(field);
}

function readOccupancy(field: string): number {
  const value = field.trim() === "" ? 1 : Number(field);
  return Number.isFinite(value) ? value : 1;
}

function readPdbAtom(line: string, record: string): Atom {
  const nameField = line.slice(12, 16);
  const residueName = line.slice(17, 20).trim();
  const symbolField = line.slice(76, 78).trim();
  const chargeField = line.slice(78, 80).trim();
  const charge = chargeField ? Number.parseInt(chargeField, 10) * (chargeField.endsWith("-") ? -1 : 1) : 0;
  return makeAtom({
    element: isElementSymbol(symbolField) ? elementForSymbol(symbolField) : elementFromAtomName(nameField, residueName),
    serial: Number.parseInt(line.slice(6, 11), 10),
    name: nameField.trim(),
    residueName,
    residueNumber: Number.parseInt(line.slice(22, 26), 10),
    insertionCode: line.slice(26, 27).trim(),
    chain: line.slice(21, 22).trim(),
    hetero: record === "HETATM",
    occupancy: readOccupancy(line.slice(54, 60)),
    bFactor: Number(line.slice(60, 66)) || 0,
    formalCharge: Number.isFinite(charge) ? charge : 0,
  });
}

function handleAtomOrHetatm(line: string, record: string, state: PdbParseState): void {
  if (!isPrimaryAltLoc(line[16] ?? " ")) {
    return;
  }
  state.current.positions.push(
    parseCoordinate(line.slice(30, 38)),
    parseCoordinate(line.slice(38, 46)),
    parseCoordinate(line.slice(46, 54)),
  );
  state.current.atoms.push(readPdbAtom(line, record));
}

function handleHelix(line: string, ranges: StructureRange[]): void {
  ranges.push({
    kind: SecondaryStructure.HELIX,
    chain: line.slice(19, 20).trim(),
    start: Number.parseInt(line.slice(21, 25), 10),
    end: Number.parseInt(line.slice(33, 37), 10),
  });
}

function handleSheet(line: string, ranges: StructureRange[]): void {
  ranges.push({
    kind: SecondaryStructure.SHEET,
    chain: line.slice(21, 22).trim(),
    start: Number.parseInt(line.slice(22, 26), 10),
    end: Number.parseInt(line.slice(33, 37), 10),
  });
}

function handleConect(line: string, conect: [number, number][]): void {
  const from = Number.parseInt(line.slice(6, 11), 10);
  for (const start of [11, 16, 21, 26]) {
    const to = Number.parseInt(line.slice(start, start + 5), 10);
    if (Number.isFinite(from) && Number.isFinite(to)) {
      conect.push([from, to]);
    }
  }
}

function handleCryst1(line: string): UnitCell | null {
  const parameters = {
    a: Number(line.slice(6, 15)),
    b: Number(line.slice(15, 24)),
    c: Number(line.slice(24, 33)),
    alpha: Number(line.slice(33, 40)),
    beta: Number(line.slice(40, 47)),
    gamma: Number(line.slice(47, 54)),
  };
  // Cryo-EM and NMR entries write a dummy 1 Å cell; ignore that and any cell that cannot be drawn.
  return parameters.a > 1.5 && isValidCell(parameters) ? new UnitCell(parameters, line.slice(55, 66).trim()) : null;
}

function processPdbLine(line: string, state: PdbParseState): void {
  const record = line.slice(0, 6);
  if (record === "ATOM  " || record === "HETATM") {
    handleAtomOrHetatm(line, record, state);
  } else if (record === "MODEL " || record === "ENDMDL") {
    closeModel(state);
  } else if (record === "HELIX ") {
    handleHelix(line, state.ranges);
  } else if (record === "SHEET ") {
    handleSheet(line, state.ranges);
  } else if (record === "CONECT") {
    handleConect(line, state.conect);
  } else if (record === "HEADER") {
    state.header = line.slice(62, 66).trim() || line.slice(10, 50).trim();
  } else if (record === "TITLE ") {
    state.title = `${state.title} ${line.slice(10).trim()}`.trim();
  } else if (record === "CRYST1") {
    state.unitCell = handleCryst1(line) ?? state.unitCell;
  }
}

/** CONECT records give HETATM connectivity (and bond order by repetition, ignored here). */
function bondsFromConect(atoms: readonly Atom[], conect: readonly [number, number][]): Bond[] {
  const bySerial = new Map<number, number>();
  atoms.forEach((atom, index) => {
    bySerial.set(atom.serial, index);
  });
  // Files may list a bond from either end or from both.
  const bonds = new Map<string, Bond>();
  for (const [from, to] of conect) {
    const i = bySerial.get(from);
    const j = bySerial.get(to);
    if (i !== undefined && j !== undefined && i !== j) {
      const [a, b] = i < j ? [i, j] : [j, i];
      bonds.set(`${a}-${b}`, { a, b, order: 1 });
    }
  }
  return [...bonds.values()];
}

export function parsePdb(text: string, fallbackTitle: string): Structure {
  const state: PdbParseState = {
    atoms: [],
    ranges: [],
    conect: [],
    frames: [],
    current: { atoms: [], positions: [] },
    skippedModels: 0,
    title: "",
    header: "",
    unitCell: null,
  };

  for (const line of text.split(/\r?\n/)) {
    processPdbLine(line, state);
  }
  closeModel(state);
  if (state.atoms.length === 0) {
    throw new StructureParseError("empty");
  }

  const bonds = bondsFromConect(state.atoms, state.conect);
  const fullTitle = [state.header, state.title].filter((s) => s.length > 0).join(": ") || fallbackTitle;
  return buildStructure({
    title: fullTitle,
    format: "PDB",
    atoms: state.atoms,
    frames: state.frames,
    bonds,
    ranges: state.ranges,
    unitCell: state.unitCell,
    warnings: state.skippedModels > 0 ? [{ key: "modelsSkipped", count: state.skippedModels }] : [],
  });
}
