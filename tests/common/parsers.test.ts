import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formulaString, hillFormula } from "../../src/common/model/Composition.js";
import { parseCif } from "../../src/common/model/parsers/parseCif.js";
import { parseStructure } from "../../src/common/model/parsers/parseStructure.js";
import { SecondaryStructure, SecondaryStructureSource } from "../../src/common/model/Structure.js";

const DATA = join(process.cwd(), "src/common/model/library/data");
const read = (file: string) => readFileSync(join(DATA, file), "utf8");

describe("MOL parser", () => {
  it("reads caffeine with bond orders and the right formula", () => {
    const s = parseStructure(read("caffeine.mol"), "caffeine.mol", "Caffeine");
    expect(s.atoms).toHaveLength(24);
    expect(formulaString(hillFormula(s))).toBe("C8H10N4O2");
    expect(s.bonds).toHaveLength(25);
    expect(s.bonds.filter((b) => b.order === 2).length).toBeGreaterThan(0);
    expect(s.title).toBe("Caffeine"); // PubChem's numeric title is replaced
  });

  it("lets M  CHG supersede the atom-block charge codes", () => {
    const mol = (properties: string[]) =>
      [
        "ions",
        "",
        "",
        "  2  0  0  0  0  0  0  0  0  0999 V2000",
        "    0.0000    0.0000    0.0000 Na  0  3  0  0  0  0  0  0  0  0  0  0",
        "    3.0000    0.0000    0.0000 Cl  0  0  0  0  0  0  0  0  0  0  0  0",
        ...properties,
        "M  END",
      ].join("\n");
    expect(parseStructure(mol([]), "a.mol").atoms.map((a) => a.formalCharge)).toEqual([1, 0]);
    // Any M  CHG line resets every atom-block charge, including Na's +1 code.
    expect(parseStructure(mol(["M  CHG  1   2  -1"]), "b.mol").atoms.map((a) => a.formalCharge)).toEqual([0, -1]);
  });
});

describe("MOL edge cases", () => {
  const mol = (title: string, bondType = 1) =>
    [
      title,
      "     RDKit          3D",
      "",
      "  2  1  0  0  0  0  0  0  0  0999 V2000",
      "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
      "    1.5000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
      `  1  2  ${bondType}  0`,
      "M  END",
    ].join("\n");

  it("falls back to the file name for a blank title, in every record", () => {
    const s = parseStructure(`${mol("")}\n$$$$\n${mol("")}\n$$$$\n`, "ethane.sdf");
    expect(s.title).toBe("ethane");
    expect(s.frames.map((f) => f.comment)).toEqual(["", ""]);
    expect(parseStructure(`${mol("One")}\r\n$$$$\r\n${mol("Two")}`, "e.sdf").frames[1]?.comment).toBe("Two");
  });

  it("draws query and coordination bonds single", () => {
    const orders = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((type) => parseStructure(mol("x", type), "x.mol").bonds[0]?.order);
    expect(orders).toEqual([1, 2, 3, 1.5, 1, 1, 1, 1, 1]);
  });
});

describe("XYZ parser", () => {
  it("perceives bonds and reads vibration modes as frames", () => {
    const s = parseStructure(read("water-vibrations.xyz"), "water-vibrations.xyz");
    expect(s.atoms).toHaveLength(3);
    expect(s.frames).toHaveLength(3);
    expect(s.frames[0]?.vibrations).not.toBeNull();
    expect(s.bonds).toHaveLength(2);
  });

  it("builds a 60-atom, 90-bond buckyball", () => {
    const s = parseStructure(read("buckminsterfullerene.xyz"), "c60.xyz");
    expect(s.atoms).toHaveLength(60);
    expect(s.bonds).toHaveLength(90);
  });

  it("loads a 36-frame torsion scan", () => {
    expect(parseStructure(read("ethane-rotation.xyz"), "e.xyz").frames).toHaveLength(36);
  });
});

describe("PDB parser", () => {
  it("reads crambin with residues and HELIX/SHEET structure", () => {
    const s = parseStructure(read("1crn.pdb"), "1crn.pdb");
    expect(s.atoms).toHaveLength(327);
    expect(s.isBiomolecule).toBe(true);
    expect(s.residues.filter((r) => r.leadAtom >= 0)).toHaveLength(46);
    expect(s.atoms.some((a) => a.secondaryStructure === SecondaryStructure.HELIX)).toBe(true);
    expect(s.atoms.some((a) => a.secondaryStructure === SecondaryStructure.SHEET)).toBe(true);
    expect(s.secondaryStructureSource).toBe(SecondaryStructureSource.FILE);
    expect(s.unitCell).not.toBeNull();
    // Crambin has three disulfide bridges, found by distance bonding.
    const sg = s.atoms.map((a, i) => (a.name === "SG" ? i : -1)).filter((i) => i >= 0);
    const ss = s.bonds.filter((b) => sg.includes(b.a) && sg.includes(b.b));
    expect(ss).toHaveLength(3);
  });

  it("reads hemoglobin's four chains and heme ligands", () => {
    const s = parseStructure(read("4hhb.pdb"), "4hhb.pdb");
    expect(new Set(s.atoms.map((a) => a.chain))).toEqual(new Set(["A", "B", "C", "D"]));
    expect(s.residues.filter((r) => r.name === "HEM")).toHaveLength(4);
  });

  it("falls back to Cα geometry without HELIX/SHEET records, and says so", () => {
    const text = read("1crn.pdb")
      .split("\n")
      .filter((l) => !/^(HELIX|SHEET)/.test(l))
      .join("\n");
    const s = parseStructure(text, "1crn.pdb");
    expect(s.secondaryStructureSource).toBe(SecondaryStructureSource.GEOMETRY);
    expect(s.atoms.some((a) => a.secondaryStructure === SecondaryStructure.HELIX)).toBe(true);
    // DNA has no protein residues, so there is no secondary structure to report.
    expect(parseStructure(read("1bna.pdb"), "1bna.pdb").secondaryStructureSource).toBe(SecondaryStructureSource.NONE);
  });
});

describe("PDB edge cases", () => {
  type Row = { name: string; residue?: string; number?: string; x?: number; occupancy?: string; element?: string };
  const atomLine = (
    { name, residue = "LIG", number = "   1 ", x = 0, occupancy = "  1.00", element = "" }: Row,
    i = 0,
  ) =>
    `HETATM${String(i + 1).padStart(5)} ${name} ${residue} A${number}   ${x.toFixed(3).padStart(8)}   0.000   0.000${occupancy}  0.00          ${element.padStart(2)}`;
  const parse = (lines: string[]) => parseStructure(lines.join("\n"), "test.pdb");

  it("reads elements from column alignment when the element columns are blank", () => {
    const cases: [string, string, string][] = [
      ["FE  ", "HEM", "Fe"],
      [" NA ", "HEM", "N"],
      ["NA  ", " NA", "Na"],
      ["CL  ", " CL", "Cl"],
      ["ZN  ", " ZN", "Zn"],
      ["MG  ", " MG", "Mg"],
      ["CA  ", " CA", "Ca"],
      [" CA ", "ALA", "C"],
      ["HG11", "VAL", "H"],
      ["HO5'", " DC", "H"],
      ["CAA1", "LIG", "C"],
      ["SE  ", "MSE", "Se"],
    ];
    for (const [name, residue, symbol] of cases) {
      expect([name, residue, parse([atomLine({ name, residue })]).atoms[0]?.element.symbol]).toEqual([
        name,
        residue,
        symbol,
      ]);
    }
  });

  it("reads CONECT records from either end, once", () => {
    const atoms = [0, 5, 10].map((x, i) => atomLine({ name: " C  ", x, element: "C" }, i));
    const s = parse([...atoms, "CONECT    2    1    3", "CONECT    3    2"]);
    expect(s.bonds.map(({ a, b }) => [a, b])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it("keeps an occupancy of zero and fills only a blank one", () => {
    const s = parse(["  0.00", "      "].map((occupancy, i) => atomLine({ name: " C  ", x: 5 * i, occupancy }, i)));
    expect(s.atoms.map((a) => a.occupancy)).toEqual([0, 1]);
  });

  it("separates residues that differ only by insertion code", () => {
    const s = parse(["  52 ", "  52A"].map((number, i) => atomLine({ name: " C  ", x: 5 * i, number }, i)));
    expect(s.residues).toHaveLength(2);
    expect(s.atoms.map((a) => a.insertionCode)).toEqual(["", "A"]);
  });

  it("skips a model with other atoms, and says so", () => {
    const model = (element: string) => ["MODEL ", atomLine({ name: ` ${element}  `, element }), "ENDMDL"];
    const s = parse([...model("C"), ...model("N"), ...model("C")]);
    expect(s.frames).toHaveLength(2);
    expect(s.atoms[0]?.element.symbol).toBe("C");
    expect(s.warnings).toEqual([{ key: "modelsSkipped", count: 1 }]);
  });

  it("ignores a malformed cell", () => {
    const cell = "CRYST1   40.960   18.650   22.520  90.00  90.77  90.00 P 1 21 1      2";
    const atom = atomLine({ name: " C  ", element: "C" });
    expect(parse([cell, atom]).unitCell?.parameters.beta).toBe(90.77);
    expect(parse([cell.replace("18.650", "  oops"), atom]).unitCell).toBeNull();
    expect(parse([cell.replace("90.77", " 0.00"), atom]).unitCell).toBeNull();
  });
});

describe("CIF parser", () => {
  it("packs rock salt into the 27-site conventional cell", () => {
    const s = parseCif(read("cod-1000041.cif"), "nacl");
    // 8 corners + 6 faces = 14 Na-type, 12 edges + 1 body = 13 Cl-type (or vice versa).
    expect(s.atoms).toHaveLength(27);
    expect(s.unitCell?.parameters.a).toBeCloseTo(5.62, 1);
    // Like ions are never bonded.
    expect(s.bonds.every((b) => s.atoms[b.a]?.element !== s.atoms[b.b]?.element)).toBe(true);
  });

  it("packs quartz from six symmetry operators", () => {
    const s = parseCif(read("cod-1011097.cif"), "quartz");
    const si = s.atoms.filter((a) => a.element.symbol === "Si").length;
    expect(si).toBeGreaterThanOrEqual(3);
    expect(s.atoms.filter((a) => a.element.symbol === "O").length).toBeGreaterThanOrEqual(6);
  });

  it("replicates cells on request", () => {
    expect(parseCif(read("cod-1000041.cif"), "nacl", [2, 2, 2]).atoms).toHaveLength(125);
  });
});

describe("crystal bonding and polyhedra", () => {
  it("bonds perovskite Ti and Ca only to oxygen and builds TiO6 octahedra", async () => {
    const { findPolyhedra } = await import("../../src/common/model/Polyhedra.js");
    const s = parseCif(read("cod-1011211.cif"), "perovskite", [2, 2, 2]);
    const symbol = (i: number) => s.atoms[i]?.element.symbol;
    expect(s.bonds.every((b) => symbol(b.a) === "O" || symbol(b.b) === "O")).toBe(true);
    const polyhedra = findPolyhedra(s, s.frames[0]!.positions);
    expect(polyhedra.length).toBe(8);
    expect(polyhedra.every((p) => symbol(p.center) === "Ti" && p.faces.length === 8)).toBe(true);
  });
});
