import { BOND_PERCEPTION_SETTINGS } from "../../MolScopeConstants.js";
/**
 * BondPerception.ts
 *
 * Jmol-style automatic bonding: two atoms are bonded when their distance is less
 * than the sum of their covalent radii plus a tolerance (0.45 Å), and more than a
 * minimum (0.4 Å, to skip overlapping alternate positions). A uniform spatial hash
 * keeps it O(n) so whole proteins rebond instantly.
 */

import type { ElementData } from "./Elements.js";
import { isMetal } from "./Elements.js";
import type { Atom, Bond } from "./Structure.js";

/** Jmol's default `bondTolerance`, Å. */
const BOND_TOLERANCE: number = BOND_PERCEPTION_SETTINGS.BOND_TOLERANCE;

/** Jmol's default `minBondDistance`, Å. */
const MIN_BOND_DISTANCE: number = BOND_PERCEPTION_SETTINGS.MIN_BOND_DISTANCE;

/** Pauling electronegativity at or above which an element counts as an anion former (S, N, O, halogens…). */
const ANION_ELECTRONEGATIVITY: number = BOND_PERCEPTION_SETTINGS.ANION_ELECTRONEGATIVITY;

const LIKE_NONMETAL_TOLERANCE: number = BOND_PERCEPTION_SETTINGS.LIKE_NONMETAL_TOLERANCE;
const METAL_SHELL_RATIO: number = BOND_PERCEPTION_SETTINGS.METAL_SHELL_RATIO;

export type BondPerceptionOptions = {
  /**
   * Crystal mode, where ions and metals sit inside the covalent cut-off without being bonded:
   *  - with more than one element, metals do not bond to their own kind (Cs–Cs in CsCl);
   *  - with anion formers present, metals do not bond to any other cation (Ca–Ti in perovskite, Mg–Si in silicates);
   *  - like nonmetals, and pairs of nonmetals that are both cations, bond only near their covalent distance
   *    (S–S in pyrite and C–C in organic crystals, but not Si–Si across an oxide);
   *  - metal–metal bonds that remain reach only the nearest shell (8 neighbours in bcc iron, not 14).
   */
  readonly crystal?: boolean;
};

/** Decides how far apart two elements may be and still bond, in Å; 0 when they never bond. */
type CutoffRule = (a: ElementData, b: ElementData) => number;

function covalentCutoff(a: ElementData, b: ElementData): number {
  return a.covalentRadius + b.covalentRadius + BOND_TOLERANCE;
}

function crystalCutoffRule(atoms: readonly Atom[]): CutoffRule {
  const multipleElements = new Set(atoms.map((atom) => atom.element.number)).size > 1;
  const isCation = (element: ElementData) => element.electronegativity < ANION_ELECTRONEGATIVITY;
  const hasAnions = atoms.some((atom) => !isCation(atom.element));
  return (a, b) => {
    const bothCations = hasAnions && isCation(a) && isCation(b);
    if (isMetal(a) || isMetal(b)) {
      return (multipleElements && a === b) || bothCations ? 0 : covalentCutoff(a, b);
    }
    return a === b || bothCations
      ? a.covalentRadius + b.covalentRadius + LIKE_NONMETAL_TOLERANCE
      : covalentCutoff(a, b);
  };
}

/** Upper bound on the length of any bond among these atoms, Å. */
export function longestCutoff(atoms: readonly Atom[]): number {
  return 2 * Math.max(0, ...new Set(atoms.map((atom) => atom.element.covalentRadius))) + BOND_TOLERANCE;
}

export function perceiveBonds(
  atoms: readonly Atom[],
  positions: Float64Array,
  options: BondPerceptionOptions = {},
): Bond[] {
  const n = atoms.length;
  if (n === 0) {
    return [];
  }
  const cutoffOf = options.crystal ? crystalCutoffRule(atoms) : covalentCutoff;
  const bonds: Bond[] = [];
  const cellSize = longestCutoff(atoms);

  const grid = new Map<string, number[]>();
  const keyOf = (i: number, j: number, k: number) => `${i},${j},${k}`;
  const cellOf = (index: number): [number, number, number] => [
    Math.floor((positions[3 * index] ?? 0) / cellSize),
    Math.floor((positions[3 * index + 1] ?? 0) / cellSize),
    Math.floor((positions[3 * index + 2] ?? 0) / cellSize),
  ];
  for (let index = 0; index < n; index++) {
    const [i, j, k] = cellOf(index);
    const key = keyOf(i, j, k);
    const bucket = grid.get(key);
    if (bucket) {
      bucket.push(index);
    } else {
      grid.set(key, [index]);
    }
  }

  for (let a = 0; a < n; a++) {
    const atomA = atoms[a];
    if (!atomA) {
      continue;
    }
    collectBondsFromNeighbors(a, atomA, atoms, positions, n, cellOf(a), keyOf, grid, cutoffOf, bonds);
  }
  return options.crystal ? keepNearestMetalShell(atoms, positions, bonds) : bonds;
}

/** Drops metal–metal bonds beyond the first coordination shell of that pair of elements. */
function keepNearestMetalShell(atoms: readonly Atom[], positions: Float64Array, bonds: readonly Bond[]): Bond[] {
  const pairOf = ({ a, b }: Bond): string | null => {
    const [elementA, elementB] = [atoms[a]?.element, atoms[b]?.element];
    return elementA && elementB && isMetal(elementA) && isMetal(elementB)
      ? [elementA.number, elementB.number].sort((x, y) => x - y).join("-")
      : null;
  };
  const lengthOf = ({ a, b }: Bond) =>
    Math.hypot(
      (positions[3 * a] ?? 0) - (positions[3 * b] ?? 0),
      (positions[3 * a + 1] ?? 0) - (positions[3 * b + 1] ?? 0),
      (positions[3 * a + 2] ?? 0) - (positions[3 * b + 2] ?? 0),
    );
  const shortest = new Map<string, number>();
  for (const bond of bonds) {
    const pair = pairOf(bond);
    if (pair) {
      shortest.set(pair, Math.min(shortest.get(pair) ?? Number.POSITIVE_INFINITY, lengthOf(bond)));
    }
  }
  return bonds.filter((bond) => {
    const pair = pairOf(bond);
    return !pair || lengthOf(bond) <= METAL_SHELL_RATIO * (shortest.get(pair) ?? 0);
  });
}

function collectBondsFromNeighbors(
  a: number,
  atomA: Atom,
  atoms: readonly Atom[],
  positions: Float64Array,
  n: number,
  cell: readonly [number, number, number],
  keyOf: (i: number, j: number, k: number) => string,
  grid: Map<string, number[]>,
  cutoffOf: CutoffRule,
  bonds: Bond[],
): void {
  const [i, j, k] = cell;
  const ax = positions[3 * a] ?? 0;
  const ay = positions[3 * a + 1] ?? 0;
  const az = positions[3 * a + 2] ?? 0;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      for (let dk = -1; dk <= 1; dk++) {
        const bucket = grid.get(keyOf(i + di, j + dj, k + dk));
        if (!bucket) {
          continue;
        }
        for (const b of bucket) {
          maybeAddBond(a, b, atomA, atoms, positions, ax, ay, az, n, cutoffOf, bonds);
        }
      }
    }
  }
}

function maybeAddBond(
  a: number,
  b: number,
  atomA: Atom,
  atoms: readonly Atom[],
  positions: Float64Array,
  ax: number,
  ay: number,
  az: number,
  n: number,
  cutoffOf: CutoffRule,
  bonds: Bond[],
): void {
  if (b <= a) {
    return;
  }
  const atomB = atoms[b];
  if (!atomB) {
    return;
  }
  const dx = (positions[3 * b] ?? 0) - ax;
  const dy = (positions[3 * b + 1] ?? 0) - ay;
  const dz = (positions[3 * b + 2] ?? 0) - az;
  const d2 = dx * dx + dy * dy + dz * dz;
  const cutoff = cutoffOf(atomA.element, atomB.element);
  if (d2 >= cutoff * cutoff || d2 <= MIN_BOND_DISTANCE * MIN_BOND_DISTANCE) {
    return;
  }
  // Hydrogens bond to at most their nearest heavy partner; skip H–H unless H2.
  if (atomA.element.number === 1 && atomB.element.number === 1 && n > 2) {
    return;
  }
  bonds.push({ a, b, order: 1 });
}
