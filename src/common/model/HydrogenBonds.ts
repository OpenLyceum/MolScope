import { HYDROGEN_BONDS_SETTINGS } from "../../MolScopeConstants.js";
/**
 * HydrogenBonds.ts
 *
 * Finds hydrogen bonds between N and O atoms 2.5–3.5 Å apart, one of which can donate and the other accept.
 *
 *  - Where the file lists hydrogens, the donor must carry one that points at the acceptor
 *    (H···A ≤ 2.5 Å, D–H···A ≥ 110°).
 *  - Where it does not (most crystal structures), donors and acceptors are known from residue and atom
 *    names, or from the bonding pattern in ligands. A nitrogen with two neighbours (backbone N–H, ring
 *    N–H) can only point its hydrogen one way, so that one is placed and tested as above; –OH and –NH₂
 *    groups are not. Contacts that are close only because the chain holds them there are left out:
 *    backbone atoms of adjacent residues, and bases stacked next to each other on one strand.
 */

import type { Vec3 } from "./Geometry.js";
import { angle, distance } from "./Geometry.js";
import type { Atom, Bond, Structure } from "./Structure.js";
import { ResidueKind } from "./Structure.js";

export const HBOND_MIN_DISTANCE: number = HYDROGEN_BONDS_SETTINGS.HBOND_MIN_DISTANCE; // Å
export const HBOND_MAX_DISTANCE: number = HYDROGEN_BONDS_SETTINGS.HBOND_MAX_DISTANCE; // Å

type Role = { readonly donates: boolean; readonly accepts: boolean };
const NO_ROLE: Role = { donates: false, accepts: false };
const DONOR: Role = { donates: true, accepts: false };
const ACCEPTOR: Role = { donates: false, accepts: true };
const BOTH: Role = { donates: true, accepts: true };

const HYDROGEN = 1;
const CARBON = 6;
const NITROGEN = 7;
const OXYGEN = 8;

/** Side-chain N and O atoms of the standard amino acids. */
const SIDE_CHAIN_ROLES = new Map<string, Role>([
  ["ARG.NE", DONOR],
  ["ARG.NH1", DONOR],
  ["ARG.NH2", DONOR],
  ["ASN.OD1", ACCEPTOR],
  ["ASN.ND2", DONOR],
  ["ASP.OD1", ACCEPTOR],
  ["ASP.OD2", ACCEPTOR],
  ["GLN.OE1", ACCEPTOR],
  ["GLN.NE2", DONOR],
  ["GLU.OE1", ACCEPTOR],
  ["GLU.OE2", ACCEPTOR],
  // Either ring nitrogen of histidine may be the protonated one.
  ["HIS.ND1", BOTH],
  ["HIS.NE2", BOTH],
  ["LYS.NZ", DONOR],
  ["SER.OG", BOTH],
  ["THR.OG1", BOTH],
  ["TRP.NE1", DONOR],
  ["TYR.OH", BOTH],
]);

/** Base N and O atoms, by one-letter base. Ring nitrogens bonded to the sugar have no role. */
const BASE_ROLES = new Map<string, Role>([
  ["A.N1", ACCEPTOR],
  ["A.N3", ACCEPTOR],
  ["A.N6", DONOR],
  ["A.N7", ACCEPTOR],
  ["C.O2", ACCEPTOR],
  ["C.N3", ACCEPTOR],
  ["C.N4", DONOR],
  ["G.N1", DONOR],
  ["G.N2", DONOR],
  ["G.N3", ACCEPTOR],
  ["G.O6", ACCEPTOR],
  ["G.N7", ACCEPTOR],
  ["I.N1", DONOR],
  ["I.N3", ACCEPTOR],
  ["I.O6", ACCEPTOR],
  ["I.N7", ACCEPTOR],
  ["T.O2", ACCEPTOR],
  ["T.N3", DONOR],
  ["T.O4", ACCEPTOR],
  ["U.O2", ACCEPTOR],
  ["U.N3", DONOR],
  ["U.O4", ACCEPTOR],
]);

const PROTEIN_BACKBONE = new Set(["N", "O", "OXT"]);

export function findHydrogenBonds(structure: Structure, positions: Float64Array): Bond[] {
  return new HydrogenBondFinder(structure, positions).find();
}

class HydrogenBondFinder {
  private readonly structure: Structure;
  private readonly atoms: readonly Atom[];
  private readonly positions: Float64Array;
  private readonly neighbors: readonly number[][];
  /** Residues whose hydrogens are in the file; -1 stands for atoms outside any residue. */
  private readonly residuesWithHydrogens: ReadonlySet<number>;

  public constructor(structure: Structure, positions: Float64Array) {
    this.structure = structure;
    this.atoms = structure.atoms;
    this.positions = positions;
    const neighbors: number[][] = structure.atoms.map(() => []);
    for (const { a, b } of structure.bonds) {
      neighbors[a]?.push(b);
      neighbors[b]?.push(a);
    }
    this.neighbors = neighbors;
    this.residuesWithHydrogens = new Set(
      structure.atoms.filter((atom) => atom.element.number === HYDROGEN).map((atom) => atom.residueIndex),
    );
  }

  public find(): Bond[] {
    const roles = new Map<number, Role>();
    this.atoms.forEach((_atom, i) => {
      const role = this.roleOf(i);
      if (role.donates || role.accepts) {
        roles.set(i, role);
      }
    });

    const cellOf = (i: number) => this.point(i).map((v) => Math.floor(v / HBOND_MAX_DISTANCE)) as Vec3;
    const grid = new Map<string, number[]>();
    for (const i of roles.keys()) {
      const key = cellOf(i).join(",");
      const bucket = grid.get(key);
      if (bucket) {
        bucket.push(i);
      } else {
        grid.set(key, [i]);
      }
    }

    const out: Bond[] = [];
    for (const [a, roleA] of roles) {
      for (const key of adjacentCells(cellOf(a))) {
        for (const b of grid.get(key) ?? []) {
          if (b > a && this.isHydrogenBond(a, roleA, b, roles.get(b) ?? NO_ROLE)) {
            out.push({ a, b, order: 0 });
          }
        }
      }
    }
    return out;
  }

  private point(i: number): Vec3 {
    const p = this.positions;
    return [p[3 * i] ?? 0, p[3 * i + 1] ?? 0, p[3 * i + 2] ?? 0];
  }

  private neighborsOf(i: number): readonly number[] {
    return this.neighbors[i] ?? [];
  }

  private hydrogensOf(i: number): number[] {
    return this.neighborsOf(i).filter((j) => this.atoms[j]?.element.number === HYDROGEN);
  }

  private hasExplicitHydrogens(i: number): boolean {
    return this.residuesWithHydrogens.has(this.atoms[i]?.residueIndex ?? -1);
  }

  // ── Who can donate and accept ────────────────────────────────────────────────

  private roleOf(i: number): Role {
    const atom = this.atoms[i];
    if (!atom || (atom.element.number !== NITROGEN && atom.element.number !== OXYGEN)) {
      return NO_ROLE;
    }
    if (this.hasExplicitHydrogens(i)) {
      return {
        donates: this.hydrogensOf(i).length > 0,
        accepts: atom.element.number === OXYGEN || this.hasLonePair(i),
      };
    }
    // Proline N, glycosidic N and nitrogens bound to a metal have no hydrogen and no free lone pair.
    if (atom.element.number === NITROGEN && this.neighborsOf(i).length >= 3) {
      return NO_ROLE;
    }
    return this.roleFromNames(atom) ?? this.roleFromBonding(i, atom);
  }

  /** A nitrogen accepts when its lone pair is free: fewer than three neighbours, or three in a pyramid. */
  private hasLonePair(i: number): boolean {
    const [a, b, c, ...more] = this.neighborsOf(i).map((j) => this.point(j));
    if (!(a && b && c)) {
      return true;
    }
    const n = this.point(i);
    const sum = angle(a, n, b) + angle(b, n, c) + angle(c, n, a);
    return more.length === 0 && sum < HYDROGEN_BONDS_SETTINGS.PLANAR_NITROGEN_ANGLE_SUM;
  }

  /** Role in a standard residue; null for ligands and unrecognised atoms. */
  private roleFromNames(atom: Atom): Role | null {
    const residue = atom.residueName.toUpperCase();
    switch (this.structure.residues[atom.residueIndex]?.kind) {
      case ResidueKind.WATER:
        return BOTH;
      case ResidueKind.AMINO:
        if (PROTEIN_BACKBONE.has(atom.name)) {
          return atom.name === "N" ? DONOR : ACCEPTOR;
        }
        return SIDE_CHAIN_ROLES.get(`${residue}.${atom.name}`) ?? null;
      case ResidueKind.NUCLEIC:
        if (atom.name === "O2'" || atom.name === "O2*") {
          return BOTH;
        }
        // Everything else on the sugar and phosphate is an ester, ether or phosphate oxygen.
        return (
          BASE_ROLES.get(`${residue.slice(-1)}.${atom.name}`) ?? (atom.element.number === OXYGEN ? ACCEPTOR : null)
        );
      default:
        return null;
    }
  }

  /** Role in a molecule without hydrogens, from how many neighbours the atom has. */
  private roleFromBonding(i: number, atom: Atom): Role {
    const neighbors = this.neighborsOf(i);
    if (atom.element.number === NITROGEN) {
      return BOTH;
    }
    const [only] = neighbors;
    if (only === undefined) {
      return BOTH; // A lone oxygen is a water.
    }
    const isHydroxyl =
      neighbors.length === 1 &&
      this.atoms[only]?.element.number === CARBON &&
      distance(this.point(i), this.point(only)) > HYDROGEN_BONDS_SETTINGS.HYDROXYL_MIN_CO_DISTANCE;
    return isHydroxyl ? BOTH : ACCEPTOR;
  }

  // ── Which pairs bond ─────────────────────────────────────────────────────────

  private isHydrogenBond(a: number, roleA: Role, b: number, roleB: Role): boolean {
    const d = distance(this.point(a), this.point(b));
    if (d < HBOND_MIN_DISTANCE || d > HBOND_MAX_DISTANCE || this.areCloseInBonds(a, b)) {
      return false;
    }
    return (
      (roleA.donates && roleB.accepts && this.canDonateTo(a, b)) ||
      (roleB.donates && roleA.accepts && this.canDonateTo(b, a))
    );
  }

  /** Bonded, or sharing a neighbour. */
  private areCloseInBonds(a: number, b: number): boolean {
    const near = this.neighborsOf(a);
    return near.includes(b) || near.some((x) => this.neighborsOf(b).includes(x));
  }

  private canDonateTo(donor: number, acceptor: number): boolean {
    const explicit = this.hasExplicitHydrogens(donor);
    if (!explicit && this.isHeldTogetherByChain(donor, acceptor)) {
      return false;
    }
    const placed = explicit ? null : this.placeHydrogen(donor);
    if (!(explicit || placed)) {
      return true; // Hydrogen position unknown: distance alone decides.
    }
    const [d, a] = [this.point(donor), this.point(acceptor)];
    const hydrogens = placed ? [placed] : this.hydrogensOf(donor).map((j) => this.point(j));
    return hydrogens.some(
      (h) =>
        distance(h, a) <= HYDROGEN_BONDS_SETTINGS.HYDROGEN_ACCEPTOR_MAX_DISTANCE &&
        angle(d, h, a) >= HYDROGEN_BONDS_SETTINGS.MIN_HYDROGEN_ANGLE,
    );
  }

  /** Hydrogen of a planar nitrogen with two neighbours: opposite their bisector. Null for other donors. */
  private placeHydrogen(donor: number): Vec3 | null {
    const [first, second, ...more] = this.neighborsOf(donor).map((j) => this.point(j));
    if (this.atoms[donor]?.element.number !== NITROGEN || !(first && second) || more.length > 0) {
      return null;
    }
    const n = this.point(donor);
    const [lengthA, lengthB] = [distance(n, first), distance(n, second)];
    const away = n.map((v, k) => (v - (first[k] ?? 0)) / lengthA + (v - (second[k] ?? 0)) / lengthB) as Vec3;
    const scale = HYDROGEN_BONDS_SETTINGS.NITROGEN_HYDROGEN_LENGTH / (Math.hypot(...away) || 1);
    return n.map((v, k) => v + scale * (away[k] ?? 0)) as Vec3;
  }

  private isHeldTogetherByChain(a: number, b: number): boolean {
    const [atomA, atomB] = [this.atoms[a], this.atoms[b]];
    if (!(atomA && atomB) || atomA.residueIndex < 0) {
      return false;
    }
    if (atomA.residueIndex === atomB.residueIndex) {
      return true;
    }
    if (atomA.chain !== atomB.chain || Math.abs(atomA.residueIndex - atomB.residueIndex) !== 1) {
      return false;
    }
    const kinds = [atomA, atomB].map((atom) => this.structure.residues[atom.residueIndex]?.kind);
    return (
      kinds.every((kind) => kind === ResidueKind.NUCLEIC) ||
      (kinds.every((kind) => kind === ResidueKind.AMINO) &&
        PROTEIN_BACKBONE.has(atomA.name) &&
        PROTEIN_BACKBONE.has(atomB.name))
    );
  }
}

/** Keys of a grid cell and its 26 neighbours. */
function adjacentCells([x, y, z]: Vec3): string[] {
  const steps = [-1, 0, 1];
  return steps.flatMap((dx) => steps.flatMap((dy) => steps.map((dz) => `${x + dx},${y + dy},${z + dz}`)));
}
