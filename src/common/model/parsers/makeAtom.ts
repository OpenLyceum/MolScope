/**
 * makeAtom.ts
 *
 * Shared Atom constructor for the parsers, so each one only supplies the fields its
 * format knows about.
 */

import type { ElementData } from "../Elements.js";
import type { Atom } from "../Structure.js";
import { SecondaryStructure } from "../Structure.js";

export type AtomFields = {
  readonly element: ElementData;
  readonly serial: number;
  readonly name?: string;
  readonly residueName?: string;
  readonly residueNumber?: number;
  readonly insertionCode?: string;
  readonly chain?: string;
  readonly hetero?: boolean;
  readonly bFactor?: number;
  readonly occupancy?: number;
  readonly formalCharge?: number;
};

export function makeAtom(fields: AtomFields): Atom {
  return {
    element: fields.element,
    serial: fields.serial,
    name: fields.name ?? `${fields.element.symbol}${fields.serial}`,
    residueName: fields.residueName ?? "",
    residueNumber: fields.residueNumber ?? 0,
    insertionCode: fields.insertionCode ?? "",
    chain: fields.chain ?? "",
    hetero: fields.hetero ?? false,
    bFactor: fields.bFactor ?? 0,
    occupancy: fields.occupancy ?? 1,
    formalCharge: fields.formalCharge ?? 0,
    secondaryStructure: SecondaryStructure.NONE,
    residueIndex: -1,
  };
}

/** Why a structure could not be read. Each reason has a translated string of the same name under `parseErrors`. */
const PARSE_ERROR_REASONS = [
  "empty",
  "unknownFormat",
  "invalidCoordinates",
  "incompatibleFrames",
  "molV3000",
  "molCounts",
  "xyzCount",
  "xyzRow",
  "cifCell",
  "cifSites",
  "invalidPdbId",
] as const;
export type ParseErrorReason = (typeof PARSE_ERROR_REASONS)[number];

export function isParseErrorReason(text: string): text is ParseErrorReason {
  return PARSE_ERROR_REASONS.some((reason) => reason === text);
}

/** Thrown for malformed input; the message is the machine-readable reason. */
export class StructureParseError extends Error {
  public constructor(reason: ParseErrorReason) {
    super(reason);
    this.name = "StructureParseError";
  }
}

/** A coordinate must be present and finite; Number("") must not turn missing data into zero. */
export function parseCoordinate(text: string | undefined): number {
  const value = text?.trim();
  const number = value ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) {
    throw new StructureParseError("invalidCoordinates");
  }
  return number;
}
