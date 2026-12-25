import { POLYHEDRA_NUMERICS, POLYHEDRA_SETTINGS } from "../../MolScopeConstants.js";
/**
 * Polyhedra.ts
 *
 * Coordination polyhedra for crystal structures (Jmol's `polyhedra` command): around
 * each cation — an atom less electronegative than all of its bonded neighbours, with
 * 4 to 12 of them — build the convex hull of the neighbours. TiO₆ octahedra in
 * perovskite and rutile, SiO₄ tetrahedra in quartz, NaCl₆ octahedra in rock salt.
 *
 * When several cations qualify, only those with the smallest coordination number are
 * kept (TiO₆ rather than CaO₁₂ in perovskite).
 *
 * Cations at the edge of the packed block have an incomplete shell and are skipped: an atom is
 * drawn only when it has as many neighbours here as its site has in the infinite crystal.
 */

import { isCationCenter } from "./Coordination.js";
import type { Structure } from "./Structure.js";

export type Polyhedron = {
  readonly center: number;
  /** Triangular faces as atom-index triples, outward-wound. */
  readonly faces: readonly (readonly [number, number, number])[];
};

const MIN_COORDINATION: number = POLYHEDRA_SETTINGS.MIN_COORDINATION;
const MAX_COORDINATION: number = POLYHEDRA_SETTINGS.MAX_COORDINATION;

const isDrawable = (coordination: number) => coordination >= MIN_COORDINATION && coordination <= MAX_COORDINATION;

/** Neighbours each atom has once its shell is complete, for cation centres; 0 for every other atom. */
function completeCoordination(structure: Structure, neighbors: readonly number[][]): ArrayLike<number> {
  return (
    structure.cationCoordination ??
    neighbors.map((list, i) => (isCationCenter(structure.atoms, i, list) ? list.length : 0))
  );
}

/** True when the crystal has cations that would show polyhedra in a large enough block. */
export function hasPolyhedronCenters(structure: Structure): boolean {
  return structure.cationCoordination?.some(isDrawable) ?? false;
}

export function findPolyhedra(structure: Structure, positions: Float64Array): Polyhedron[] {
  const neighbors: number[][] = structure.atoms.map(() => []);
  for (const bond of structure.bonds) {
    neighbors[bond.a]?.push(bond.b);
    neighbors[bond.b]?.push(bond.a);
  }
  const complete = completeCoordination(structure, neighbors);

  // Largest coordination number of each cation element.
  const largest = new Map<number, number>();
  structure.atoms.forEach((atom, i) => {
    const coordination = complete[i] ?? 0;
    if (isDrawable(coordination)) {
      largest.set(atom.element.number, Math.max(largest.get(atom.element.number) ?? 0, coordination));
    }
  });
  // With several cation types (Ca and Ti in perovskite), show the tighter framework
  // polyhedra — the smallest coordination number — as Jmol users usually ask for.
  const framework = Math.min(...largest.values());

  const out: Polyhedron[] = [];
  structure.atoms.forEach((atom, center) => {
    const list = neighbors[center] ?? [];
    if (isDrawable(list.length) && list.length === complete[center] && largest.get(atom.element.number) === framework) {
      const faces = convexHullFaces(list, positions, center);
      if (faces.length > 0) {
        out.push({ center, faces });
      }
    }
  });
  return out;
}

/** Brute-force hull of ≤ 12 points: a triangle is a face if every other point lies on one side. */
function convexHullFaces(points: readonly number[], p: Float64Array, center: number): [number, number, number][] {
  const get = (i: number) => [p[3 * i] ?? 0, p[3 * i + 1] ?? 0, p[3 * i + 2] ?? 0] as const;
  const c = get(center);
  const faces: [number, number, number][] = [];
  const eps: number = POLYHEDRA_NUMERICS.FACE_COPLANAR_TOLERANCE;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      for (let k = j + 1; k < points.length; k++) {
        maybeAddHullFace(points[i] ?? 0, points[j] ?? 0, points[k] ?? 0, points, get, c, eps, faces);
      }
    }
  }
  return faces;
}

type Point3 = readonly [number, number, number];

function maybeAddHullFace(
  ia: number,
  ib: number,
  ic: number,
  points: readonly number[],
  get: (i: number) => Point3,
  center: Point3,
  eps: number,
  faces: [number, number, number][],
): void {
  const a = get(ia);
  const b = get(ib);
  const d = get(ic);
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
  const n = [
    (u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0),
    (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0),
    (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0),
  ];
  const side = (q: readonly number[]) =>
    (n[0] ?? 0) * ((q[0] ?? 0) - a[0]) + (n[1] ?? 0) * ((q[1] ?? 0) - a[1]) + (n[2] ?? 0) * ((q[2] ?? 0) - a[2]);
  if (!isOneSidedFace(ia, ib, ic, points, get, side, eps)) {
    return;
  }
  // Skip coplanar duplicates (a square face yields two triangles plus two degenerate ones).
  if (faces.some((f) => f.includes(ia) && f.includes(ib) && f.includes(ic))) {
    return;
  }
  // Wind outward: the centre must be on the negative side.
  faces.push(side(center) > 0 ? [ia, ic, ib] : [ia, ib, ic]);
}

function isOneSidedFace(
  ia: number,
  ib: number,
  ic: number,
  points: readonly number[],
  get: (i: number) => Point3,
  side: (q: readonly number[]) => number,
  eps: number,
): boolean {
  let positive = 0;
  let negative = 0;
  for (const other of points) {
    if (other === ia || other === ib || other === ic) {
      continue;
    }
    const s = side(get(other));
    if (s > eps) {
      positive++;
    } else if (s < -eps) {
      negative++;
    }
  }
  return !(positive > 0 && negative > 0);
}
