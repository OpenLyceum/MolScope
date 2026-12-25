import { UNIT_CELL_SETTINGS } from "../../MolScopeConstants.js";
/**
 * UnitCell.ts
 *
 * Crystal cell geometry and symmetry. Converts cell parameters (a, b, c, α, β, γ)
 * into the fractional→Cartesian matrix (a along x, b in the xy plane — the
 * standard PDB/CIF orthogonalisation), parses symmetry operators written as
 * "x,y,z" / "-y,x-y,1/3+z", and packs the asymmetric unit into one or more cells
 * the way Jmol's `load file {n m l}` does.
 */

import { roundSymmetric } from "scenerystack/dot";
import type { Vec3 } from "./Geometry.js";

export type CellParameters = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  /** Degrees. */
  readonly alpha: number;
  readonly beta: number;
  readonly gamma: number;
};

/** One symmetry operation: f' = R f + t on fractional coordinates. */
export type SymmetryOperator = {
  readonly rotation: readonly number[]; // row-major 3×3
  readonly translation: Vec3;
};

/** Distance under which packed atoms are duplicates, or count as lying on a cell face, Å. */
const POSITION_TOLERANCE: number = UNIT_CELL_SETTINGS.POSITION_TOLERANCE;

/** True when the lengths and angles describe a real, non-degenerate cell. */
export function isValidCell({ a, b, c, alpha, beta, gamma }: CellParameters): boolean {
  const isAngle = (angle: number) => angle > 0 && angle < 180;
  if (!([a, b, c].every((v) => Number.isFinite(v) && v > 0) && [alpha, beta, gamma].every(isAngle))) {
    return false;
  }
  const [ca, cb, cg] = [alpha, beta, gamma].map((angle) => Math.cos((angle * Math.PI) / 180)) as Vec3;
  // The squared volume of the unit-edge cell; not positive when the three angles cannot meet.
  return 1 - ca * ca - cb * cb - cg * cg + 2 * ca * cb * cg > 0;
}

export class UnitCell {
  public readonly parameters: CellParameters;
  public readonly spaceGroup: string;
  /** Columns are the cell vectors a, b, c in Cartesian Å (row-major storage). */
  private readonly matrix: readonly number[];

  public constructor(parameters: CellParameters, spaceGroup = "") {
    this.parameters = parameters;
    this.spaceGroup = spaceGroup;
    const { a, b, c } = parameters;
    const toRad = Math.PI / 180;
    const ca = Math.cos(parameters.alpha * toRad);
    const cb = Math.cos(parameters.beta * toRad);
    const cg = Math.cos(parameters.gamma * toRad);
    const sg = Math.sin(parameters.gamma * toRad);
    const cx = c * cb;
    const cy = (c * (ca - cb * cg)) / sg;
    const cz = Math.sqrt(Math.max(0, c * c - cx * cx - cy * cy));
    this.matrix = [a, b * cg, cx, 0, b * sg, cy, 0, 0, cz];
  }

  /** Fractional → Cartesian Å. */
  public toCartesian(f: Vec3): Vec3 {
    const m = this.matrix;
    return [
      (m[0] ?? 0) * f[0] + (m[1] ?? 0) * f[1] + (m[2] ?? 0) * f[2],
      (m[3] ?? 0) * f[0] + (m[4] ?? 0) * f[1] + (m[5] ?? 0) * f[2],
      (m[6] ?? 0) * f[0] + (m[7] ?? 0) * f[1] + (m[8] ?? 0) * f[2],
    ];
  }

  /** Cartesian Å → fractional (inverts the upper-triangular matrix). */
  public toFractional(p: Vec3): Vec3 {
    const m = this.matrix;
    const m00 = m[0] ?? 1;
    const m01 = m[1] ?? 0;
    const m02 = m[2] ?? 0;
    const m11 = m[4] ?? 1;
    const m12 = m[5] ?? 0;
    const m22 = m[8] ?? 1;
    const fz = p[2] / m22;
    const fy = (p[1] - m12 * fz) / m11;
    const fx = (p[0] - m01 * fy - m02 * fz) / m00;
    return [fx, fy, fz];
  }

  /** The 8 Cartesian corners of a block of `range` cells, ordered by binary (i, j, k). */
  public corners(range: Vec3 = [1, 1, 1]): Vec3[] {
    const out: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      out.push(this.toCartesian([i & 1 ? range[0] : 0, i & 2 ? range[1] : 0, i & 4 ? range[2] : 0]));
    }
    return out;
  }

  /** Distances between opposite faces of the cell along a, b and c, Å. */
  public planeSpacings(): Vec3 {
    const [x, y, z] = [this.toFractional([1, 0, 0]), this.toFractional([0, 1, 0]), this.toFractional([0, 0, 1])];
    return [0, 1, 2].map((k) => 1 / Math.hypot(x[k] ?? 0, y[k] ?? 0, z[k] ?? 0)) as Vec3;
  }

  /** Cell volume, Å³. */
  public volume(): number {
    const m = this.matrix;
    return (m[0] ?? 0) * (m[4] ?? 0) * (m[8] ?? 0);
  }
}

/** The 12 edges of a box given its {@link UnitCell.corners} indices. */
export const CELL_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

/**
 * Parses one symmetry operator such as "x,y,z", "-y, x-y, z+1/3" or "1/2+x,-y,z".
 * Returns null on anything it does not understand.
 */
export function parseSymmetryOperator(text: string): SymmetryOperator | null {
  const parts = text
    .replace(/['"\s]/g, "")
    .toLowerCase()
    .split(",");
  if (parts.length !== 3) {
    return null;
  }
  const rotation: number[] = [];
  const translation: Vec3 = [0, 0, 0];
  for (let row = 0; row < 3; row++) {
    const parsed = parseOperatorRow(parts[row] ?? "");
    if (!parsed) {
      return null;
    }
    rotation.push(...parsed.coefficients);
    translation[row] = parsed.constant;
  }
  return { rotation, translation };
}

function parseOperatorRow(expr: string): { coefficients: number[]; constant: number } | null {
  const coefficients = [0, 0, 0];
  let constant = 0;
  const terms = expr.match(/[+-]?[^+-]+/g);
  if (!terms) {
    return null;
  }
  for (const term of terms) {
    const parsed = parseOperatorTerm(term);
    if (!parsed) {
      return null;
    }
    if (parsed.axisIndex >= 0) {
      coefficients[parsed.axisIndex] = parsed.value;
    } else {
      constant += parsed.value;
    }
  }
  return { coefficients, constant };
}

function parseOperatorTerm(term: string): { axisIndex: number; value: number } | null {
  const sign = term.startsWith("-") ? -1 : 1;
  const body = term.replace(/^[+-]/, "");
  const axis = body.search(/[xyz]/);
  if (axis >= 0) {
    const variable = body[axis] ?? "x";
    const factorText = body.replace(/[xyz*]/g, "");
    const factor = factorText === "" ? 1 : parseFraction(factorText);
    if (factor === null) {
      return null;
    }
    return { axisIndex: "xyz".indexOf(variable), value: sign * factor };
  }
  const value = parseFraction(body);
  if (value === null) {
    return null;
  }
  return { axisIndex: -1, value: sign * value };
}

function parseFraction(text: string): number | null {
  if (text.includes("/")) {
    const [n, d] = text.split("/");
    const value = Number(n) / Number(d);
    return Number.isFinite(value) ? value : null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function applyOperator(op: SymmetryOperator, f: Vec3): Vec3 {
  const r = op.rotation;
  return [
    (r[0] ?? 0) * f[0] + (r[1] ?? 0) * f[1] + (r[2] ?? 0) * f[2] + op.translation[0],
    (r[3] ?? 0) * f[0] + (r[4] ?? 0) * f[1] + (r[5] ?? 0) * f[2] + op.translation[1],
    (r[6] ?? 0) * f[0] + (r[7] ?? 0) * f[1] + (r[8] ?? 0) * f[2] + op.translation[2],
  ];
}

/** An asymmetric-unit site to be packed. */
export type CellSite<T> = {
  readonly fractional: Vec3;
  readonly data: T;
};

/**
 * Applies every symmetry operator to every site, wraps into the cell, removes
 * duplicates, and replicates over `range` cells — including atoms that sit on the
 * far faces, so a 1×1×1 NaCl cell shows all 27 sites like Jmol's `packed`. Atoms are
 * never moved: one just inside the far face keeps its place and gains an image at the near face.
 */
export function packCell<T>(
  sites: readonly CellSite<T>[],
  operators: readonly SymmetryOperator[],
  range: Vec3,
  cell: UnitCell,
): CellSite<T>[] {
  const identity: SymmetryOperator = {
    rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    translation: [0, 0, 0],
  };
  const ops = operators.length > 0 ? operators : [identity];
  const { a, b, c } = cell.parameters;
  const faceTolerance: Vec3 = [POSITION_TOLERANCE / a, POSITION_TOLERANCE / b, POSITION_TOLERANCE / c];
  const unique = collectUniqueSites(sites, ops, cell, faceTolerance);
  const packed: CellSite<T>[] = [];
  for (const site of unique) {
    expandSiteOverRange(site, range, faceTolerance, packed);
  }
  return packed;
}

function collectUniqueSites<T>(
  sites: readonly CellSite<T>[],
  ops: readonly SymmetryOperator[],
  cell: UnitCell,
  faceTolerance: Vec3,
): CellSite<T>[] {
  const unique: CellSite<T>[] = [];
  for (const site of sites) {
    const local: Vec3[] = [];
    for (const op of ops) {
      const f = applyOperator(op, site.fractional).map((v, k) => wrapIntoCell(v, faceTolerance[k] ?? 0)) as Vec3;
      if (!local.some((g) => isSamePosition(f, g, cell))) {
        local.push(f);
      }
    }
    for (const f of local) {
      if (!unique.some((u) => isSamePosition(u.fractional, f, cell))) {
        unique.push({ fractional: f, data: site.data });
      }
    }
  }
  return unique;
}

function expandSiteOverRange<T>(site: CellSite<T>, range: Vec3, faceTolerance: Vec3, packed: CellSite<T>[]): void {
  const [fx, fy, fz] = site.fractional;
  for (let i = 0; i <= range[0]; i++) {
    for (let j = 0; j <= range[1]; j++) {
      for (let k = 0; k <= range[2]; k++) {
        const g: Vec3 = [fx + i, fy + j, fz + k];
        if (
          g[0] <= range[0] + faceTolerance[0] &&
          g[1] <= range[1] + faceTolerance[1] &&
          g[2] <= range[2] + faceTolerance[2]
        ) {
          packed.push({ fractional: g, data: site.data });
        }
      }
    }
  }
}

/** Wraps into [0, 1), except that a value within tolerance of 1 becomes slightly negative instead of being moved to 0. */
function wrapIntoCell(value: number, tolerance: number): number {
  const wrapped = value - Math.floor(value);
  return wrapped >= 1 - tolerance ? wrapped - 1 : wrapped;
}

/** Points closer than the position tolerance, modulo lattice translations. */
function isSamePosition(a: Vec3, b: Vec3, cell: UnitCell): boolean {
  const offset = a.map((v, k) => {
    const d = v - (b[k] ?? 0);
    return d - roundSymmetric(d);
  }) as Vec3;
  return Math.hypot(...cell.toCartesian(offset)) <= POSITION_TOLERANCE;
}
