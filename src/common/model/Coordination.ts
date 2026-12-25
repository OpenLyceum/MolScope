/**
 * Coordination.ts
 *
 * True coordination numbers in a crystal. A packed block cuts through the shells of the atoms at its
 * edge, so counting bonds inside it understates them (Na in one rock-salt cell seems to have 5
 * neighbours). Here each site is counted inside a block padded on every side by the longest bond.
 */

import { longestCutoff, perceiveBonds } from "./BondPerception.js";
import type { Vec3 } from "./Geometry.js";
import type { Atom } from "./Structure.js";
import type { CellSite, SymmetryOperator, UnitCell } from "./UnitCell.js";
import { packCell } from "./UnitCell.js";

/**
 * Coordination number of every site that is a cation centre: less electronegative than all of its
 * neighbours. Other sites map to 0. Keyed by the asymmetric-unit site's data, which symmetry copies share.
 */
export function cationCoordinationBySite<T>(
  sites: readonly CellSite<T>[],
  operators: readonly SymmetryOperator[],
  cell: UnitCell,
  toAtom: (data: T, index: number) => Atom,
): Map<T, number> {
  const reach = longestCutoff(sites.map((site, i) => toAtom(site.data, i)));
  // How far, in cells, the longest bond can reach past each face of the central cell.
  const margin = cell.planeSpacings().map((spacing) => reach / spacing);
  const pad = margin.map((m) => Math.max(1, Math.ceil(m)));
  const range = pad.map((p) => 1 + 2 * p) as Vec3;
  const isWithin = (fractional: Vec3, extra: readonly number[]) =>
    fractional.every((f, k) => {
      const first = pad[k] ?? 1;
      const slack = extra[k] ?? 0;
      return f >= first - slack && f <= first + 1 + slack;
    });
  const block = packCell(sites, operators, range, cell).filter((site) =>
    isWithin(
      site.fractional,
      margin.map((m) => m + EDGE_SLACK),
    ),
  );

  const atoms = block.map((site, i) => toAtom(site.data, i));
  const positions = new Float64Array(3 * block.length);
  block.forEach((site, i) => {
    positions.set(cell.toCartesian(site.fractional), 3 * i);
  });
  const neighbors: number[][] = atoms.map(() => []);
  for (const bond of perceiveBonds(atoms, positions, { crystal: true })) {
    neighbors[bond.a]?.push(bond.b);
    neighbors[bond.b]?.push(bond.a);
  }

  const coordination = new Map<T, number>();
  const centralSlack = [EDGE_SLACK, EDGE_SLACK, EDGE_SLACK];
  block.forEach((site, i) => {
    if (!coordination.has(site.data) && isWithin(site.fractional, centralSlack)) {
      const list = neighbors[i] ?? [];
      coordination.set(site.data, isCationCenter(atoms, i, list) ? list.length : 0);
    }
  });
  return coordination;
}

/** Slack, in cells, for sites lying on a cell face. */
const EDGE_SLACK = 0.02;

/** True for an atom with neighbours that are all more electronegative than itself. */
export function isCationCenter(atoms: readonly Atom[], center: number, neighbors: readonly number[]): boolean {
  const en = atoms[center]?.element.electronegativity ?? Number.POSITIVE_INFINITY;
  return neighbors.length > 0 && neighbors.every((j) => (atoms[j]?.element.electronegativity ?? 0) > en);
}
