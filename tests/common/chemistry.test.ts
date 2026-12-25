/** Library structures against known chemistry, and the crystal and hydrogen-bond rules behind them. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyColorScheme, ColorScheme } from "../../src/common/model/ColorSchemes.js";
import { formulaString, hillFormula } from "../../src/common/model/Composition.js";
import { findHydrogenBonds } from "../../src/common/model/HydrogenBonds.js";
import { LibraryCategory, libraryEntries } from "../../src/common/model/library/StructureLibrary.js";
import { findPolyhedra, hasPolyhedronCenters } from "../../src/common/model/Polyhedra.js";
import { parseStructure } from "../../src/common/model/parsers/parseStructure.js";
import type { Structure } from "../../src/common/model/Structure.js";

const DATA = join(process.cwd(), "src/common/model/library/data");
const read = (file: string) => readFileSync(join(DATA, file), "utf8");
const load = (file: string, n = 1) => parseStructure(read(file), file, "", [n, n, n]);
const sorted = (texts: Iterable<string>) => [...texts].sort((a, b) => (a < b ? -1 : 1));
const elements = (s: Structure) => sorted(new Set(s.atoms.map((a) => a.element.symbol))).join(" ");
const hydrogenBonds = (s: Structure) => findHydrogenBonds(s, s.frames[0]!.positions);
const polyhedra = (s: Structure) => findPolyhedra(s, s.frames[0]!.positions);

function neighborCounts(s: Structure): number[] {
  const counts = s.atoms.map(() => 0);
  for (const { a, b } of s.bonds) {
    counts[a]!++;
    counts[b]!++;
  }
  return counts;
}

/** A P1 crystal from "label x y z" rows in a 10 Å cube, so 0.1 is 1 Å. */
function cif(rows: string[], { formula = "", symmetry = ["x,y,z"], header = [] as string[], a = 10 } = {}): string {
  return [
    "data_test",
    ...["a", "b", "c"].map((k) => `_cell_length_${k} ${a}`),
    ...["alpha", "beta", "gamma"].map((k) => `_cell_angle_${k} 90`),
    ...(formula ? [`_chemical_formula_sum '${formula}'`] : []),
    ...header,
    ...(symmetry.length > 0 ? ["loop_", "_symmetry_equiv_pos_as_xyz", ...symmetry.map((op) => `'${op}'`)] : []),
    "loop_",
    ...["label", "fract_x", "fract_y", "fract_z"].map((k) => `_atom_site_${k}`),
    ...rows,
  ].join("\n");
}
const parseCifText = (text: string) => parseStructure(text, "test.cif");
const bondNames = (s: Structure) => s.bonds.map((b) => `${s.atoms[b.a]!.name}-${s.atoms[b.b]!.name}`).sort();

describe("library elements", () => {
  it("reads every small molecule as its known formula", () => {
    const formulas = Object.fromEntries(
      libraryEntries(LibraryCategory.MOLECULES).map((e) => [e.id, formulaString(hillFormula(load(e.file)))]),
    );
    expect(formulas).toEqual({
      water: "H2O",
      ammonia: "H3N",
      methane: "CH4",
      formaldehyde: "CH2O",
      "hydrogen-peroxide": "H2O2",
      "carbon-dioxide": "CO2",
      ethylene: "C2H4",
      acetylene: "C2H2",
      ethanol: "C2H6O",
      "acetic-acid": "C2H4O2",
      urea: "CH4N2O",
      benzene: "C6H6",
      cyclohexane: "C6H12",
      "sulfur-hexafluoride": "F6S",
      "phosphorus-pentachloride": "Cl5P",
      "xenon-tetrafluoride": "F4Xe",
      buckminsterfullerene: "C60",
      glycine: "C2H5NO2",
      alanine: "C3H7NO2",
      phenylalanine: "C9H11NO2",
      glucose: "C6H12O6",
      sucrose: "C12H22O11",
      "ascorbic-acid": "C6H8O6",
      dopamine: "C8H11NO2",
      serotonin: "C10H12N2O",
      testosterone: "C19H28O2",
      cholesterol: "C27H46O",
      "adenosine-triphosphate": "C10H16N5O13P3",
      caffeine: "C8H10N4O2",
      nicotine: "C10H14N2",
      aspirin: "C9H8O4",
      paracetamol: "C8H9NO2",
      ibuprofen: "C13H18O2",
      capsaicin: "C18H27NO3",
      morphine: "C17H19NO3",
      "penicillin-g": "C16H18N2O4S",
      "water-vibrations": "H2O",
      "carbon-dioxide-vibrations": "CO2",
      "ethane-rotation": "C2H6",
    });
  });

  it("finds the expected elements in every biomolecule", () => {
    const found = libraryEntries(LibraryCategory.BIOMOLECULES).map((e) => [e.id, elements(load(e.file))]);
    expect(Object.fromEntries(found)).toEqual({
      "1crn": "C N O S",
      "1ubq": "C N O S",
      "4ins": "C N O S Zn",
      "1ema": "C N O S Se",
      "2ptc": "C Ca N O S",
      "1hho": "C Fe N O P S",
      "4hhb": "C Fe N O P S",
      "1bna": "C N O P",
    });
  });
});

describe("library crystals", () => {
  // Elements, and atoms in one packed cell; cation coordination; polyhedra drawn in 1 and 8 cells.
  it.each([
    ["cod-1000041.cif", "Cl Na", 27, "Na", 6, 0, 13],
    ["cod-1000043.cif", "Ca F", 22, "Ca", 8, 0, 13],
    ["cod-1011097.cif", "O Si", 12, "Si", 4, 0, 12],
    ["cod-1011211.cif", "Ca O Ti", 15, "Ti", 6, 1, 8],
    ["cod-1100043.cif", "S Zn", 18, "Zn", 4, 0, 13],
    ["cod-1100044.cif", "S Zn", 5, "Zn", 4, 0, 3],
    ["cod-1534781.cif", "O Ti", 15, "Ti", 6, 1, 9],
    ["cod-9008789.cif", "Cl Cs", 9, "Cs", 8, 0, 1],
  ])("%s has only complete polyhedra", (file, symbols, count, cation, coordination, inOne, inEight) => {
    for (const [n, drawn] of [
      [1, inOne],
      [2, inEight],
    ] as const) {
      const s = load(file, n);
      expect(elements(s)).toBe(symbols);
      if (n === 1) {
        expect(s.atoms).toHaveLength(count);
      }
      const site = s.atoms.findIndex((a) => a.element.symbol === cation);
      expect(s.cationCoordination?.[site]).toBe(coordination);
      expect(hasPolyhedronCenters(s)).toBe(true);
      const counts = neighborCounts(s);
      const found = polyhedra(s);
      expect(found).toHaveLength(drawn);
      expect(found.every((p) => s.atoms[p.center]!.element.symbol === cation)).toBe(true);
      expect(found.every((p) => counts[p.center] === coordination)).toBe(true);
    }
  });

  it.each([
    ["iron, bcc", "cod-4113928.cif", "Fe", 9, 8],
    ["copper, fcc", "cod-9008468.cif", "Cu", 14, 12],
    ["diamond", "cod-9008564.cif", "C", 18, 4],
    ["graphite", "cod-9008569.cif", "C", 15, 3],
  ])("%s has its known coordination and no polyhedra", (_name, file, symbol, count, coordination) => {
    expect(load(file).atoms).toHaveLength(count);
    const s = load(file, 3);
    expect(elements(s)).toBe(symbol);
    expect(Math.max(...neighborCounts(s))).toBe(coordination);
    expect(hasPolyhedronCenters(s)).toBe(false);
    expect(polyhedra(s)).toEqual([]);
  });
});

describe("CIF site labels", () => {
  const symbolsOf = (rows: string[], formula = "") =>
    parseCifText(cif(rows, { formula })).atoms.map((a) => a.element.symbol);

  it("settles capitals with the elements the file declares", () => {
    const rows = ["FE1 0.2 0.2 0.2", "CL1 0.5 0.5 0.5", "NA1 0.8 0.8 0.8"];
    expect(symbolsOf(rows, "Cl Fe Na")).toEqual(["Fe", "Cl", "Na"]);
    // Without calcium in the formula, CA1 is a carbon.
    expect(symbolsOf(["CA1 0.2 0.2 0.2"], "C6 H6")).toEqual(["C"]);
  });

  it("takes both letters when the first alone is no element", () => {
    expect(symbolsOf(["ZN1 0.2 0.2 0.2", "MG1 0.5 0.5 0.5"])).toEqual(["Zn", "Mg"]);
  });
});

describe("crystal bonding", () => {
  it("bonds an organic molecule in full", () => {
    const rows = ["C1 0.2 0.2 0.2", "C2 0.354 0.2 0.2", "O1 0.4 0.33 0.2", "H1 0.16 0.3 0.2"];
    expect(bondNames(parseCifText(cif(rows, { formula: "C2 H O" })))).toEqual(["C1-C2", "C1-H1", "C2-O1"]);
  });

  it("bonds the S–S pair of pyrite, but not iron to iron", () => {
    // Pyrite: Fe at (0,0,0), S at (u,u,u) with u = 0.385, a = 5.418 Å, space group Pa-3.
    const signs = ["x,y,z", "1/2-x,-y,1/2+z", "-x,1/2+y,1/2-z", "1/2+x,1/2-y,-z"];
    const inverted = ["-x,-y,-z", "1/2+x,y,1/2-z", "x,1/2-y,1/2+z", "1/2-x,1/2+y,z"];
    const s = parseCifText(
      cif(["Fe1 0 0 0", "S1 0.385 0.385 0.385"], { formula: "Fe S2", symmetry: [...signs, ...inverted], a: 5.418 }),
    );
    const symbolPairs = new Set(
      s.bonds.map((b) => sorted([b.a, b.b].map((i) => s.atoms[i]!.element.symbol)).join("-")),
    );
    expect(symbolPairs).toEqual(new Set(["Fe-S", "S-S"]));
  });
});

describe("CIF packing", () => {
  it("does not move an atom that is merely near a face", () => {
    const s = parseCifText(cif(["C1 0.9905 0.5 0.5"], { a: 30 }));
    expect(s.atoms).toHaveLength(1);
    expect(s.frames[0]!.positions[0]).toBeCloseTo(29.715, 6);
  });

  it("keeps the coordinate of an atom on a face and adds its image", () => {
    const s = parseCifText(cif(["C1 0.999 0.5 0.5"]));
    const xs = [0, 1].map((i) => s.frames[0]!.positions[3 * i]);
    expect(s.atoms).toHaveLength(2);
    expect(xs[0]).toBeCloseTo(-0.01, 6);
    expect(xs[1]).toBeCloseTo(9.99, 6);
  });

  it("warns about unreadable and missing symmetry", () => {
    const row = ["C1 0.1 0.2 0.3"];
    const header = ["_symmetry_space_group_name_H-M 'P 21/c'"];
    expect(parseCifText(cif(row, { symmetry: ["x,y,z", "nonsense"], header })).warnings).toEqual([
      { key: "symmetrySkipped", count: 1 },
    ]);
    expect(parseCifText(cif(row, { symmetry: [], header })).warnings).toEqual([{ key: "symmetryMissing" }]);
    expect(parseCifText(cif(row, { symmetry: [], header: ["_symmetry_space_group_name_H-M 'P 1'"] })).warnings).toEqual(
      [],
    );
    expect(load("cod-1000041.cif").warnings).toEqual([]);
  });

  it("rejects cell angles that cannot meet", () => {
    const text = cif(["C1 0 0 0"]).replace(/_cell_angle_(alpha|beta) 90/g, "_cell_angle_$1 30");
    expect(() => parseCifText(text)).toThrow("cifCell");
  });
});

describe("hydrogen bonds", () => {
  it.each(["caffeine", "glucose", "sucrose", "ascorbic-acid", "adenosine-triphosphate"])(
    "finds none in %s, whose hydrogens point elsewhere",
    (id) => {
      expect(hydrogenBonds(load(`${id}.mol`))).toEqual([]);
    },
  );

  it("needs a hydrogen that points at the acceptor", () => {
    const dimer = (hx: number, hy: number) =>
      parseStructure(
        `6\ndimer\nO 0 0 0\nH ${hx} ${hy} 0\nH -0.24 -0.93 0\nO 2.9 0 0\nH 3.3 0.87 0\nH 3.3 -0.87 0\n`,
        "dimer.xyz",
      );
    expect(hydrogenBonds(dimer(0.96, 0))).toHaveLength(1);
    expect(hydrogenBonds(dimer(-0.24, 0.93))).toHaveLength(0);
  });

  it("finds close to the 32 Watson–Crick bonds of the DNA dodecamer, all between strands", () => {
    const s = load("1bna.pdb");
    const isBase = (i: number) => /^[NO]\d$/.test(s.atoms[i]!.name) && s.atoms[i]!.residueName !== "HOH";
    const pairs = hydrogenBonds(s).filter((b) => isBase(b.a) && isBase(b.b));
    const between = pairs.filter((b) => s.atoms[b.a]!.chain !== s.atoms[b.b]!.chain);
    expect(between.length).toBeGreaterThanOrEqual(32);
    expect(between.length).toBeLessThanOrEqual(38);
    // Every residue n pairs with 25 - n.
    const paired = new Set(
      between
        .filter((b) => s.atoms[b.a]!.residueNumber + s.atoms[b.b]!.residueNumber === 25)
        .map((b) => s.atoms[b.a]!.residueNumber),
    );
    expect(paired.size).toBe(12);
    expect(pairs.length - between.length).toBeLessThanOrEqual(2);
  });

  it("shows the helix i→i+4 pattern in crambin and no backbone contacts between neighbours", () => {
    const s = load("1crn.pdb");
    const steps = hydrogenBonds(s).map((b) => {
      const [a, c] = [s.atoms[b.a]!, s.atoms[b.b]!];
      return { step: c.residueNumber - a.residueNumber, names: sorted([a.name, c.name]).join("") };
    });
    const backbone = steps.filter((h) => /^(N|O|OXT)+$/.test(h.names));
    expect(backbone.every((h) => h.step > 1 && h.names === "NO")).toBe(true);
    const count = (step: number) => backbone.filter((h) => h.step === step).length;
    expect(count(4)).toBeGreaterThan(count(3));
  });
});

describe("vibrational modes", () => {
  it.each(["water-vibrations.xyz", "carbon-dioxide-vibrations.xyz"])("%s keep the centre of mass still", (file) => {
    const s = load(file);
    for (const frame of s.frames) {
      for (let axis = 0; axis < 3; axis++) {
        const momentum = s.atoms.reduce((sum, a, i) => sum + a.element.mass * frame.vibrations![3 * i + axis]!, 0);
        expect(Math.abs(momentum)).toBeLessThan(1e-3);
      }
    }
  });
});

describe("rainbow colouring", () => {
  it("runs from blue at the N-terminus to red at the C-terminus", () => {
    const s = load("1crn.pdb");
    const colors = new Uint32Array(s.atoms.length);
    applyColorScheme(s, ColorScheme.GROUP, new Uint8Array(s.atoms.length).fill(1), colors);
    expect(colors[0]).toBe(0x0000ff);
    expect(colors[s.residues.at(-1)!.firstAtom]).toBe(0xff0000);
  });
});
