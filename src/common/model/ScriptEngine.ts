import { SCRIPT_ENGINE_SETTINGS } from "../../MolScopeConstants.js";
/**
 * ScriptEngine.ts
 *
 * Interprets the Jmol scripting commands MolScope supports. Commands are separated
 * by `;` or new lines, `#` starts a comment, and every display command acts on the
 * current selection, exactly as in Jmol:
 *
 *   load caffeine | load $aspirin (PubChem) | load =1crn (RCSB PDB) | load quartz {2 2 2}
 *   select <expr> | restrict <expr> | display <expr> | hide <expr>
 *   spacefill [on|off|<Å>|<n>%] | cpk | wireframe [on|off|<Å>] | style <name>
 *   cartoon|trace|backbone [on|off] | color [<scheme>|<colour>] | color background <colour>
 *   label [<format>|on|off] | measure <a> <b> [<c> [<d>]] | measure off
 *   spin [on|off|<°/s>] | rotate [x|y|z] <°> | zoom [<%>|in|out] | center [<expr>] | reset
 *   hbonds|unitcell|axes|polyhedra|vibration|animation [on|off]
 *   frame [<n>|next|prev] | set <perspective|halos|hydrogens|picking> <value> | echo <text> | help
 *
 * Integer sizes are RasMol units of 1/250 Å, as in Jmol; sizes with a decimal point are Å.
 *
 * The engine knows nothing about Scenery: it drives a {@link ScriptTarget} and
 * reports {@link ScriptMessage}s whose text the view localises.
 */

import type { SelectionContext } from "./AtomSelection.js";
import { evaluateSelection, SelectionSyntaxError } from "./AtomSelection.js";
import type { ColorSchemeValue } from "./ColorSchemes.js";
import { COLOR_SCHEMES, parseColor } from "./ColorSchemes.js";
import type { DisplayState, DisplayStyleValue } from "./DisplayState.js";
import { DisplayStyle, WIREFRAME_LINE } from "./DisplayState.js";
import type { Vec3 } from "./Geometry.js";

export const ScriptMessageKey = {
  SELECTED: "selected",
  LOADED: "loaded",
  LOADING: "loading",
  MEASURED: "measured",
  ECHO: "echo",
  HELP: "help",
  UNKNOWN_COMMAND: "unknownCommand",
  BAD_SELECTION: "badSelection",
  BAD_ARGUMENT: "badArgument",
  NO_STRUCTURE: "noStructure",
  LOAD_FAILED: "loadFailed",
} as const;
type ScriptMessageKeyValue = (typeof ScriptMessageKey)[keyof typeof ScriptMessageKey];

type ScriptMessageArgs = {
  selected: { count: number };
  loaded: { title: string; count: number };
  loading: Record<string, never>;
  measured: { value: number; count: number };
  echo: { text: string };
  help: { commands: string };
  unknownCommand: { command: string };
  badSelection: { token: string };
  badArgument: { argument: string };
  noStructure: Record<string, never>;
  loadFailed: { reason: string };
};

export type ScriptMessage = {
  [Key in ScriptMessageKeyValue]: {
    readonly key: Key;
    readonly isError: boolean;
    readonly args: Readonly<ScriptMessageArgs[Key]>;
  };
}[ScriptMessageKeyValue];

/** Superseded work is neither a successful load nor a user-facing script error. */
export class ScriptCancelledError extends Error {}

/** Where `load` should get its data from. */
export type LoadRequest =
  | { readonly source: "library"; readonly id: string; readonly range: Vec3 }
  | { readonly source: "pubchem"; readonly name: string }
  | { readonly source: "pdb"; readonly id: string };

export const ToggleOption = {
  HBONDS: "hbonds",
  UNIT_CELL: "unitcell",
  AXES: "axes",
  POLYHEDRA: "polyhedra",
  VIBRATION: "vibration",
  ANIMATION: "animation",
  PERSPECTIVE: "perspective",
  HALOS: "halos",
  HYDROGENS: "hydrogens",
} as const;
export type ToggleOptionValue = (typeof ToggleOption)[keyof typeof ToggleOption];

export const PickingMode = {
  ROTATE: "rotate",
  IDENTIFY: "identify",
  DISTANCE: "distance",
  ANGLE: "angle",
  TORSION: "torsion",
  SELECT: "select",
  CENTER: "center",
} as const;
export type PickingModeValue = (typeof PickingMode)[keyof typeof PickingMode];

/** How many atoms each measuring mode needs. */
export const NEEDED_PICKS: Partial<Record<PickingModeValue, number>> = { distance: 2, angle: 3, torsion: 4 };

/** What the engine needs from the viewer. Implemented by ViewerModel. */
export type ScriptTarget = {
  readonly displayState: DisplayState | null;
  readonly frameCount: number;
  selectionContext(): SelectionContext | null;
  /** Throws on failure (network, parse); the engine reports it. */
  load(request: LoadRequest, fromScript?: boolean): Promise<{ title: string; atomCount: number }>;
  setSpin(on: boolean, degreesPerSecond?: number): void;
  rotate(axis: Vec3, degrees: number): void;
  setZoomPercent(percent: number): void;
  zoomBy(factor: number): void;
  resetView(): void;
  centerOn(mask: Uint8Array | null): void;
  setBackground(color: number | null): void;
  addMeasurement(atoms: readonly number[]): number | null;
  clearMeasurements(): void;
  setToggle(option: ToggleOptionValue, on: boolean): void;
  setFrame(frame: number | "next" | "prev"): void;
  setPickingMode(mode: PickingModeValue): void;
  setColorScheme(scheme: ColorSchemeValue): void;
  setStyle(style: DisplayStyleValue): void;
  /** Called after any direct DisplayState edit so the view repaints. */
  displayChanged(): void;
  /** Resolves a library name such as "caffeine" or "quartz" to an id, or null. */
  findLibraryEntry(name: string): string | null;
};

const ON_WORDS = new Set(["on", "true", "yes"]);
const OFF_WORDS = new Set(["off", "false", "no", "none"]);

/** Reads an on/off argument, where nothing means on. Null when it is neither. */
function parseSwitch(text: string): boolean | null {
  if (text === "" || text === "1" || ON_WORDS.has(text)) {
    return true;
  }
  return text === "0" || OFF_WORDS.has(text) ? false : null;
}

/** Reads a finite number; null for an empty or malformed argument, which Number() would read as 0 or NaN. */
function parseNumber(text: string): number | null {
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : null;
}

type Size = { readonly percent: number } | { readonly angstroms: number };

/** Reads a radius as Jmol does: "n%", a decimal in Å, or an integer in RasMol units of 1/250 Å. */
function parseSize(text: string): Size | null {
  const isPercent = text.endsWith("%");
  const value = parseNumber(isPercent ? text.slice(0, -1) : text);
  if (value === null || value < 0) {
    return null;
  }
  if (isPercent) {
    return { percent: value };
  }
  return { angstroms: text.includes(".") ? value : value / SCRIPT_ENGINE_SETTINGS.RASMOL_UNITS_PER_ANGSTROM };
}

/** Splits on spaces, keeping balanced parentheses together. Null when they do not balance. */
function splitExpressions(text: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  const flush = () => {
    if (current !== "") {
      parts.push(current);
    }
    current = "";
  };
  for (const ch of text) {
    if (depth === 0 && (ch === "(" || /\s/.test(ch))) {
      flush();
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
    }
    if (depth < 0) {
      return null;
    }
    if (depth > 0 || !/\s/.test(ch)) {
      current += ch;
    }
    if (ch === ")" && depth === 0) {
      flush();
    }
  }
  flush();
  return depth === 0 ? parts : null;
}

const STYLE_NAMES: Record<string, DisplayStyleValue> = {
  wireframe: DisplayStyle.WIREFRAME,
  sticks: DisplayStyle.STICKS,
  stick: DisplayStyle.STICKS,
  ballandstick: DisplayStyle.BALL_AND_STICK,
  ball: DisplayStyle.BALL_AND_STICK,
  spacefill: DisplayStyle.SPACEFILL,
  cpk: DisplayStyle.SPACEFILL,
  cartoon: DisplayStyle.CARTOON,
  cartoons: DisplayStyle.CARTOON,
  trace: DisplayStyle.TRACE,
  backbone: DisplayStyle.BACKBONE,
};

const COMMANDS = [
  "load",
  "select",
  "restrict",
  "display",
  "hide",
  "spacefill",
  "cpk",
  "wireframe",
  "style",
  "cartoon",
  "trace",
  "backbone",
  "color",
  "background",
  "label",
  "measure",
  "spin",
  "rotate",
  "zoom",
  "center",
  "reset",
  "hbonds",
  "unitcell",
  "axes",
  "polyhedra",
  "vibration",
  "animation",
  "frame",
  "set",
  "echo",
  "help",
];

/**
 * Splits a script into commands on `;` and new lines, dropping `#` comments, keeping quoted text intact.
 * A quote only opens a string at the start of a word, so nucleic-acid primes (`.C4'`) stay atom names.
 * @internal Exported for unit tests; not part of the application API.
 */
export function splitCommands(script: string): string[] {
  const out: string[] = [];
  for (const line of script.split(/\r?\n/)) {
    let current = "";
    let quote: string | null = null;
    for (const ch of line) {
      if (quote) {
        current += ch;
        if (ch === quote) {
          quote = null;
        }
      } else if ((ch === '"' || ch === "'") && !/[\w'*]$/.test(current)) {
        quote = ch;
        current += ch;
      } else if (ch === "#") {
        break;
      } else if (ch === ";") {
        out.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
  }
  return out.filter((c) => c.length > 0);
}

export class ScriptEngine {
  private readonly target: ScriptTarget;

  public constructor(target: ScriptTarget) {
    this.target = target;
  }

  /** Runs a whole script, returning every message in order. */
  public async run(script: string, isCurrent: () => boolean = () => true): Promise<ScriptMessage[]> {
    const messages: ScriptMessage[] = [];
    for (const command of splitCommands(script)) {
      if (!isCurrent()) {
        return [];
      }
      try {
        const result = await this.execute(command);
        if (!isCurrent()) {
          return [];
        }
        messages.push(...result);
        if (result.some((m) => m.isError)) {
          break; // Jmol stops a script at the first error.
        }
      } catch (error) {
        if (!isCurrent() || error instanceof ScriptCancelledError) {
          return [];
        }
        messages.push(
          error instanceof SelectionSyntaxError
            ? { key: ScriptMessageKey.BAD_SELECTION, isError: true, args: { token: error.token } }
            : {
                key: ScriptMessageKey.LOAD_FAILED,
                isError: true,
                args: { reason: error instanceof Error ? error.message : "" },
              },
        );
        break;
      }
    }
    return messages;
  }

  private execute(command: string): ScriptMessage[] | Promise<ScriptMessage[]> {
    const [head = "", ...restTokens] = command.split(/\s+/);
    const verb = head.toLowerCase();
    const rest = command.slice(head.length).trim();
    const args = restTokens.map((t) => t.toLowerCase());
    const first = args[0] ?? "";

    if (verb === "help") {
      return [{ key: ScriptMessageKey.HELP, isError: false, args: { commands: COMMANDS.join(", ") } }];
    }
    if (verb === "echo") {
      return [{ key: ScriptMessageKey.ECHO, isError: false, args: { text: rest.replace(/^["']|["']$/g, "") } }];
    }
    if (verb === "load") {
      return this.load(rest);
    }

    const viewResult = this.executeViewCommand(verb, args, first);
    if (viewResult !== null) {
      return viewResult;
    }

    const toggle = this.toggleFor(verb);
    if (toggle) {
      // Jmol's `hbonds calculate` is the only extra argument.
      return this.setSwitch(toggle, toggle === ToggleOption.HBONDS && first === "calculate" ? "on" : first);
    }

    const state = this.target.displayState;
    const context = this.target.selectionContext();
    if (!(state && context)) {
      return COMMANDS.includes(verb)
        ? [{ key: ScriptMessageKey.NO_STRUCTURE, isError: true, args: {} }]
        : [{ key: ScriptMessageKey.UNKNOWN_COMMAND, isError: true, args: { command: head } }];
    }

    return this.executeStructureCommand(verb, rest, args, first, head, state, context);
  }

  private setSwitch(option: ToggleOptionValue, argument: string): ScriptMessage[] {
    const on = parseSwitch(argument);
    if (on === null) {
      return [badArgument(argument)];
    }
    this.target.setToggle(option, on);
    return [];
  }

  /** View / camera commands that do not need a loaded structure. Returns null if `verb` is not one of them. */
  private executeViewCommand(verb: string, args: readonly string[], first: string): ScriptMessage[] | null {
    switch (verb) {
      case "spin":
        return this.cmdSpin(first);
      case "rotate":
        return this.cmdRotate(args, first);
      case "zoom":
        return this.cmdZoom(first);
      case "reset":
        this.target.resetView();
        return [];
      case "background":
        return this.background(first);
      case "frame":
      case "model":
        return this.cmdFrame(first);
      case "set":
        return this.set(args);
      default:
        return null;
    }
  }

  /** Commands that act on the current selection / display state. */
  private executeStructureCommand(
    verb: string,
    rest: string,
    args: readonly string[],
    first: string,
    head: string,
    state: DisplayState,
    context: SelectionContext,
  ): ScriptMessage[] {
    switch (verb) {
      case "select":
        return this.cmdSelect(state, rest, context);
      case "restrict":
        return this.cmdRestrict(state, rest, context);
      case "display":
      case "hide":
        return this.cmdDisplayHide(state, rest, context, verb === "hide");
      case "spacefill":
      case "cpk":
        return this.spacefill(state, first);
      case "wireframe":
        return this.cmdWireframe(state, first);
      case "style":
        return this.cmdStyle(first);
      case "cartoon":
      case "cartoons":
      case "ribbon":
      case "ribbons":
      case "trace":
      case "backbone":
        return this.cmdPolymer(state, verb, first);
      case "color":
      case "colour":
        return this.color(state, args);
      case "label":
      case "labels":
        return this.cmdLabel(state, rest, first);
      case "measure":
      case "measures":
      case "measurements":
      case "monitor":
        return this.measure(args, context);
      case "center":
      case "centre":
        this.target.centerOn(rest ? evaluateSelection(rest, context) : null);
        return [];
      default:
        return [{ key: ScriptMessageKey.UNKNOWN_COMMAND, isError: true, args: { command: head } }];
    }
  }

  private cmdSpin(first: string): ScriptMessage[] {
    if (first === "" || ON_WORDS.has(first)) {
      this.target.setSpin(true);
    } else if (OFF_WORDS.has(first)) {
      this.target.setSpin(false);
    } else {
      const rate = parseNumber(first);
      if (rate === null) {
        return [badArgument(first)];
      }
      if (rate === 0) {
        this.target.setSpin(false);
      } else {
        this.target.setSpin(true, rate);
      }
    }
    return [];
  }

  private cmdRotate(args: readonly string[], first: string): ScriptMessage[] {
    const axisName = ["x", "y", "z"].includes(first) ? first : "y";
    const degrees = parseNumber((["x", "y", "z"].includes(first) ? args[1] : first) ?? "");
    if (degrees === null) {
      return [badArgument(args.join(" "))];
    }
    const axis: Vec3 = axisName === "x" ? [1, 0, 0] : axisName === "y" ? [0, 1, 0] : [0, 0, 1];
    this.target.rotate(axis, degrees);
    return [];
  }

  private cmdZoom(first: string): ScriptMessage[] {
    if (first === "in") {
      this.target.zoomBy(1.25);
    } else if (first === "out") {
      this.target.zoomBy(SCRIPT_ENGINE_SETTINGS.ZOOM_OUT_FACTOR);
    } else if (first === "" || ON_WORDS.has(first)) {
      this.target.setZoomPercent(100);
    } else {
      const percent = parseNumber(first.replace(/%$/, ""));
      if (percent === null || percent <= 0) {
        return [badArgument(first)];
      }
      this.target.setZoomPercent(percent);
    }
    return [];
  }

  private cmdFrame(first: string): ScriptMessage[] {
    if (first === "next" || first === "prev") {
      this.target.setFrame(first);
      return [];
    }
    const count = this.target.frameCount;
    if (count === 0) {
      return [{ key: ScriptMessageKey.NO_STRUCTURE, isError: true, args: {} }];
    }
    const n = parseNumber(first);
    if (n === null || !Number.isInteger(n) || n < 1 || n > count) {
      return [badArgument(first)];
    }
    this.target.setFrame(n - 1);
    return [];
  }

  private cmdSelect(state: DisplayState, rest: string, context: SelectionContext): ScriptMessage[] {
    state.setSelection(evaluateSelection(rest, context));
    this.target.displayChanged();
    return [{ key: ScriptMessageKey.SELECTED, isError: false, args: { count: state.selectedCount() } }];
  }

  private cmdRestrict(state: DisplayState, rest: string, context: SelectionContext): ScriptMessage[] {
    const mask = evaluateSelection(rest, context);
    state.setSelection(mask.map((v) => 1 - v));
    state.setHidden(true);
    state.setSelection(mask);
    state.setHidden(false);
    this.target.displayChanged();
    return [{ key: ScriptMessageKey.SELECTED, isError: false, args: { count: state.selectedCount() } }];
  }

  private cmdDisplayHide(state: DisplayState, rest: string, context: SelectionContext, hide: boolean): ScriptMessage[] {
    const previous = state.selected.slice();
    state.setSelection(evaluateSelection(rest || "all", context));
    state.setHidden(hide);
    state.setSelection(previous);
    this.target.displayChanged();
    return [];
  }

  private cmdWireframe(state: DisplayState, first: string): ScriptMessage[] {
    if (first === "" || ON_WORDS.has(first)) {
      state.setBondRadius(WIREFRAME_LINE);
    } else if (OFF_WORDS.has(first)) {
      state.setBondRadius(0);
    } else {
      const size = parseSize(first);
      if (!(size && "angstroms" in size)) {
        return [badArgument(first)];
      }
      state.setBondRadius(size.angstroms);
    }
    this.target.displayChanged();
    return [];
  }

  private cmdStyle(first: string): ScriptMessage[] {
    const name = first.replace(/[-_\s&]/g, "");
    const style = Object.hasOwn(STYLE_NAMES, name) ? STYLE_NAMES[name] : undefined;
    if (!style) {
      return [badArgument(first)];
    }
    this.target.setStyle(style);
    return [];
  }

  private cmdPolymer(state: DisplayState, verb: string, first: string): ScriptMessage[] {
    const kind = verb === "trace" ? "trace" : verb === "backbone" ? "backbone" : "cartoon";
    const on = parseSwitch(first);
    if (on === null) {
      return [badArgument(first)];
    }
    state.setPolymer(kind, on);
    this.target.displayChanged();
    return [];
  }

  private cmdLabel(state: DisplayState, rest: string, first: string): ScriptMessage[] {
    const format = rest.replace(/^["']|["']$/g, "");
    state.setLabel(OFF_WORDS.has(first) ? null : ON_WORDS.has(first) || first === "" ? "%a" : format);
    this.target.displayChanged();
    return [];
  }

  private async load(rest: string): Promise<ScriptMessage[]> {
    const rangeMatch = /\{\s*(\d+)\s+(\d+)\s+(\d+)\s*\}/.exec(rest);
    const range: Vec3 = rangeMatch
      ? ([Number(rangeMatch[1]), Number(rangeMatch[2]), Number(rangeMatch[3])].map((v) =>
          Math.min(SCRIPT_ENGINE_SETTINGS.MAX_CELL_PACKING, Math.max(1, v)),
        ) as Vec3)
      : [1, 1, 1];
    const name = rest
      .replace(/\{[^}]*\}/, "")
      .trim()
      .replace(/^["']|["']$/g, "");
    if (name === "") {
      return [badArgument("")];
    }
    let request: LoadRequest;
    if (name.startsWith("=")) {
      request = { source: "pdb", id: name.slice(1) };
    } else if (name.startsWith("$") || name.startsWith(":")) {
      request = { source: "pubchem", name: name.slice(1) };
    } else {
      const id = this.target.findLibraryEntry(name);
      // Unknown names fall back to PubChem, as Jmol's `load $name` does.
      request = id ? { source: "library", id, range } : { source: "pubchem", name };
    }
    const result = await this.target.load(request, true);
    return [{ key: ScriptMessageKey.LOADED, isError: false, args: { title: result.title, count: result.atomCount } }];
  }

  private background(arg: string): ScriptMessage[] {
    if (arg === "" || arg === "default") {
      this.target.setBackground(null);
      return [];
    }
    const color = parseColor(arg);
    if (color === null) {
      return [badArgument(arg)];
    }
    this.target.setBackground(color);
    return [];
  }

  private spacefill(state: DisplayState, arg: string): ScriptMessage[] {
    if (arg === "" || ON_WORDS.has(arg)) {
      state.setAtomRadius(100, true);
    } else if (OFF_WORDS.has(arg)) {
      state.setAtomRadius(0, false);
    } else {
      const size = parseSize(arg);
      if (!size) {
        return [badArgument(arg)];
      }
      if ("percent" in size) {
        state.setAtomRadius(size.percent, true);
      } else {
        state.setAtomRadius(size.angstroms, false);
      }
    }
    this.target.displayChanged();
    return [];
  }

  private color(state: DisplayState, args: readonly string[]): ScriptMessage[] {
    let [what = "", value = ""] = args;
    if (what === "background") {
      return this.background(value);
    }
    if (["atoms", "atom", "cartoon", "cartoons", "bonds", "trace"].includes(what)) {
      what = value;
    }
    const scheme =
      COLOR_SCHEMES.find((s) => s.toLowerCase() === what.toLowerCase()) ??
      (what === "element" ? "cpk" : what === "jmol" ? "cpk" : what === "shapely" ? "amino" : undefined);
    if (scheme) {
      this.target.setColorScheme(scheme);
      return [];
    }
    const color = parseColor(args.slice(args[0] === what ? 0 : 1).join(""));
    if (color === null) {
      return [badArgument(what)];
    }
    state.setColor(color);
    this.target.displayChanged();
    return [];
  }

  private measure(args: readonly string[], context: SelectionContext): ScriptMessage[] {
    const first = args[0] ?? "";
    if (OFF_WORDS.has(first) || first === "delete") {
      this.target.clearMeasurements();
      return [];
    }
    // Each argument is an atom serial number or a parenthesised expression naming one atom.
    const joined = args.join(" ");
    const parts = splitExpressions(joined);
    if (!parts) {
      return [badArgument(joined)];
    }
    const indices: number[] = [];
    for (const part of parts) {
      const expression = part.startsWith("(") ? part.slice(1, -1) : `atomno=${part}`;
      const mask = evaluateSelection(expression, context);
      const index = mask.indexOf(1);
      if (index < 0) {
        return [badArgument(part)];
      }
      indices.push(index);
    }
    if (indices.length < 2 || indices.length > 4) {
      return [badArgument(joined)];
    }
    const value = this.target.addMeasurement(indices);
    return value === null
      ? [badArgument(joined)]
      : [{ key: ScriptMessageKey.MEASURED, isError: false, args: { value, count: indices.length } }];
  }

  private set(args: readonly string[]): ScriptMessage[] {
    const [name = "", value = ""] = args;
    switch (name) {
      case "perspectivedepth":
      case "perspective":
        return this.setSwitch(ToggleOption.PERSPECTIVE, value);
      case "selectionhalos":
      case "halos":
        return this.setSwitch(ToggleOption.HALOS, value);
      case "showhydrogens":
      case "hydrogens":
        return this.setSwitch(ToggleOption.HYDROGENS, value);
      case "picking": {
        const mode = Object.values(PickingMode).find((m) => m === value) ?? (value === "ident" ? "identify" : null);
        if (!mode) {
          return [badArgument(value)];
        }
        this.target.setPickingMode(mode);
        return [];
      }
      case "background":
        return this.background(value);
      default:
        return [badArgument(name)];
    }
  }

  private toggleFor(verb: string): ToggleOptionValue | null {
    switch (verb) {
      case "hbonds":
      case "hbond":
        return ToggleOption.HBONDS;
      case "unitcell":
        return ToggleOption.UNIT_CELL;
      case "axes":
        return ToggleOption.AXES;
      case "polyhedra":
        return ToggleOption.POLYHEDRA;
      case "vibration":
        return ToggleOption.VIBRATION;
      case "animation":
      case "anim":
        return ToggleOption.ANIMATION;
      default:
        return null;
    }
  }
}

function badArgument(argument: string): ScriptMessage {
  return { key: ScriptMessageKey.BAD_ARGUMENT, isError: true, args: { argument } };
}
