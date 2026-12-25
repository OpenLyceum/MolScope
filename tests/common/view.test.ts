/** What the panels say: menu state, translations at run time, and text for screen readers. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Bounds2 } from "scenerystack/dot";
import { Node, RichText, Text } from "scenerystack/scenery";
import { ComboBox } from "scenerystack/sun";
import { describe, expect, it, vi } from "vitest";
import { ColorScheme } from "../../src/common/model/ColorSchemes.js";
import { DisplayStyle, SMALL_MOLECULE_STYLES } from "../../src/common/model/DisplayState.js";
import { LibraryCategory } from "../../src/common/model/library/StructureLibrary.js";
import { PickingMode } from "../../src/common/model/ScriptEngine.js";
import { ViewerModel } from "../../src/common/model/ViewerModel.js";
import { formatLoadError } from "../../src/common/view/formatters.js";
import { ScriptConsoleNode } from "../../src/common/view/ScriptConsoleNode.js";
import { StructureInfoPanel } from "../../src/common/view/StructureInfoPanel.js";
import { ViewerControlPanel } from "../../src/common/view/ViewerControlPanel.js";
import { wheelZoomFactor } from "../../src/common/view/wheel.js";

const read = (file: string) => readFileSync(join(process.cwd(), "src/common/model/library/data", file), "utf8");

async function makeModel(category = LibraryCategory.MOLECULES as "molecules" | "crystals", entry = "caffeine") {
  const model = new ViewerModel({
    category,
    defaultEntryId: entry,
    defaultStyle: DisplayStyle.BALL_AND_STICK,
    defaultColorScheme: ColorScheme.ELEMENT,
    fetchText: () => Promise.reject(new Error("HTTP 404")),
  });
  await model.loadEntry(entry);
  return model;
}

function descendants(node: Node): Node[] {
  return [node, ...node.children.flatMap(descendants)];
}
const visibleText = (node: Node): string[] =>
  descendants(node)
    .filter((n) => (n instanceof RichText || n instanceof Text) && n.visible)
    .map((n) => (n as Text).string);
const paragraphs = (node: Node): string =>
  descendants(node)
    .map((n) => n.accessibleParagraph)
    .filter((text) => text !== null)
    .join("\n");
/** Collects what a node announces; without a display nothing reaches a screen reader. */
function announcements(node: Node): unknown[] {
  const spy = vi.spyOn(node, "addAccessibleResponse").mockImplementation(() => undefined);
  return new Proxy([] as unknown[], {
    get: (_target, key) =>
      Reflect.get(
        spy.mock.calls.map(([text]) => text).filter((text) => text !== ""),
        key,
      ),
  });
}

const controlPanel = (model: ViewerModel, showCrystalOptions = false) =>
  new ViewerControlPanel(model, new Node(), {
    styles: SMALL_MOLECULE_STYLES,
    colorSchemes: [ColorScheme.ELEMENT],
    showBiomoleculeOptions: false,
    showCrystalOptions,
    openFile: () => undefined,
    width: 236,
  });

describe("parse errors", () => {
  it("shows a sentence for every known reason and passes on network errors", () => {
    for (const reason of ["empty", "molV3000", "cifCell", "xyzRow", "unknownFormat", "invalidPdbId"]) {
      expect(formatLoadError(reason)).toMatch(/^[A-Z].* .*\.$/);
    }
    expect(formatLoadError("HTTP 404")).toBe("HTTP 404");
  });
});

describe("text for screen readers", () => {
  it("describes the structure and measurements", async () => {
    const model = await makeModel();
    const info = new StructureInfoPanel(model, 210, [PickingMode.ROTATE]);
    model.addMeasurement([0, 1]);
    const text = paragraphs(info);
    expect(text).toContain("Caffeine");
    expect(text).toContain("C8H10N4O2; 194.19 g/mol; 24 atoms · 25 bonds");
    expect(text).toMatch(/Measurements: O1–O2: [\d.]+ Å/);
    info.dispose();
  });

  it("announces script results and errors once each", async () => {
    const model = await makeModel();
    const node = new ScriptConsoleNode(model, new Bounds2(0, 0, 500, 96));
    const said = announcements(node);
    await model.runScript("select carbon");
    await model.runScript("frobnicate");
    await model.runScript("measure 1 2"); // announced by the viewer
    expect([...said]).toEqual(["8 atoms selected", "Unknown command: frobnicate"]);
    expect(paragraphs(node)).toContain("Unknown command: frobnicate");
    node.dispose();
  });

  it("announces every failed load, even the same failure twice, and symmetry warnings", async () => {
    const model = await makeModel();
    const info = new StructureInfoPanel(model, 210, [PickingMode.ROTATE]);
    const said = announcements(info);
    for (let i = 0; i < 2; i++) {
      expect(() => model.loadText("", "empty.pdb")).toThrow("empty");
    }
    await model.runScript("load =nope");
    const message = "Could not load: The file contains no atoms.";
    expect([...said]).toEqual([message, message, expect.stringContaining("A PDB code is a digit")]);
    model.loadText(read("cod-1011211.cif").replace(/^x,y,z$/m, "x,y,q"), "damaged.cif");
    expect(said.at(-1)).toBe("Unreadable symmetry operators skipped: 1. Atoms may be missing.");
    expect(visibleText(info).join()).toContain("Unreadable symmetry operators skipped: 1");
    info.dispose();
  });
});

describe("structure menu", () => {
  it("offers (opened file) only while one is open", async () => {
    const model = await makeModel();
    const panel = controlPanel(model);
    // Only the structure menus have this item; isItemVisible asserts on the others.
    const shown = () =>
      descendants(panel)
        .filter((n) => n instanceof ComboBox)
        .filter((combo) => visibleText(combo).some((text) => text === "(opened file)")).length;
    const loaded = shown();
    model.loadText(read("water.mol"), "water.mol");
    expect(shown()).toBeGreaterThan(loaded);
    await model.loadEntry("caffeine");
    expect(shown()).toBe(loaded);
    panel.dispose();
  });
});

describe("polyhedra note", () => {
  it("suggests more cells only when that would help", async () => {
    const model = await makeModel(LibraryCategory.CRYSTALS, "sodium-chloride");
    const panel = controlPanel(model, true);
    const note = () => visibleText(panel).find((text) => /polyhedr(on|a) /.test(text));
    expect(note()).toBeUndefined();
    model.polyhedraProperty.value = true;
    expect(note()).toContain("Try 2×2×2 cells");
    model.cellRangeProperty.value = 2;
    await expect.poll(() => model.structure?.atoms.length).toBe(125);
    expect(note()).toBeUndefined();
    await model.loadEntry("copper");
    expect(note()).toContain("no coordination polyhedra");
    panel.dispose();
  });
});

describe("wheel zoom", () => {
  const zoom = (deltaY: number, deltaMode = 0) => wheelZoomFactor({ deltaY, deltaMode });
  it("is proportional to the travel and ignores sideways scrolling", () => {
    expect(zoom(0)).toBe(1);
    expect(zoom(-100)).toBeCloseTo(1.15);
    expect(zoom(100)).toBeCloseTo(1 / 1.15);
    expect(zoom(-2) ** 20).toBeCloseTo(1.15 ** 0.4);
    expect(zoom(-5000)).toBeCloseTo(1.15); // capped
    expect(zoom(-3, 1)).toBeCloseTo(1.15); // three lines
  });
});
