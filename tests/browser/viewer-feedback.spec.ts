/** Feedback that needs the real app: runtime language, tooltip position, wheel, menus and the accessible page. */
import { expect, type Page, test } from "@playwright/test";
import type { Node, RichText } from "scenerystack/scenery";
import type { ScreenView } from "scenerystack/sim";
import type { ViewerModel } from "../../src/common/model/ViewerModel.js";

type SimulationWindow = {
  announced?: string[];
  phet: {
    joist: {
      localeProperty: { value: string };
      sim: { selectedScreenProperty: { value: { model: ViewerModel; view: ScreenView } } };
    };
  };
};
type ViewerInternals = {
  viewerNode: {
    tooltip: Node;
    canvasNode: { moleculeRenderer: { screenPosition(i: number): { x: number; y: number } } };
  };
  consoleNode: Node;
};

async function ready(page: Page, screen = 1) {
  await page.goto(`/?screens=${screen}&ea`);
  await page.getByRole("textbox").waitFor();
  await page.waitForFunction(() => {
    const model = (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value.model;
    return model.structure !== null && model.loadStateProperty.value === "idle";
  });
}

const run = (page: Page, script: string) =>
  page.evaluate(async (text) => {
    await (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value.model.runScript(text);
  }, script);

/** Text of the parallel DOM, which is what a screen reader sees. */
const accessibleText = (page: Page) =>
  page.evaluate(() => document.querySelector(".a11y-pdom-root")?.textContent ?? "");
/** Records everything the live regions say, since each message is cleared soon after. */
const recordAnnouncements = (page: Page) =>
  page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as SimulationWindow).announced = said;
    const observer = new MutationObserver((records) => {
      said.push(...records.map((record) => record.target.textContent ?? ""));
    });
    for (const region of document.querySelectorAll("[aria-live]")) {
      observer.observe(region, { childList: true, characterData: true, subtree: true });
    }
  });
const announced = (page: Page) => page.evaluate(() => (window as unknown as SimulationWindow).announced ?? []);

test("everything on screen follows a change of language", async ({ page }) => {
  await ready(page);
  await run(page, "set picking distance; select carbon");
  await run(page, "load =nope");
  await page.evaluate(() => {
    (window as unknown as SimulationWindow).phet.joist.localeProperty.value = "fr";
  });
  const text = await accessibleText(page);
  expect(text).toContain("Caféine : 24 atomes");
  expect(text).toContain("Cliquez sur deux atomes pour mesurer une distance");
  expect(text).toContain("8 atomes sélectionnés");
  expect(text).toContain("Un code PDB est formé d'un chiffre");
  expect(text).not.toMatch(/Caffeine|Ball & Stick|Element|Click|selected|Load failed/);
});

test("script output, structure details and picks reach screen readers", async ({ page }) => {
  await ready(page);
  await recordAnnouncements(page);
  const input = page.getByRole("textbox", { name: "Jmol script command", exact: true });
  await input.fill("select carbon");
  await input.press("Enter");
  await expect.poll(() => announced(page)).toContain("8 atoms selected");
  const text = await accessibleText(page);
  expect(text).toContain("8 atoms selected");
  expect(text).toContain("C8H10N4O2");
  await run(page, "select all; set picking select");
  await page.getByText("Molecule viewer", { exact: true }).focus();
  await page.keyboard.press("n");
  await page.keyboard.press("Enter");
  await expect.poll(() => announced(page)).toContain("O1 · O #1 removed, 23 selected");
});

test("the tooltip stays with its atom through zoom, pan and frames", async ({ page }) => {
  await ready(page);
  const place = () =>
    page.evaluate(() => {
      const { model, view } = (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value;
      const { viewerNode } = view as unknown as ViewerInternals;
      const atom = viewerNode.canvasNode.moleculeRenderer.screenPosition(model.hoveredAtomProperty.value ?? 0);
      return { gap: Math.round(viewerNode.tooltip.top - atom.y), y: atom.y };
    });
  await page.evaluate(() => {
    const model = (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value.model;
    model.hoveredAtomProperty.value = 1;
  });
  const before = await place();
  await run(page, "zoom 130");
  await expect.poll(async () => Math.abs((await place()).y - before.y)).toBeGreaterThan(5);
  await expect.poll(async () => (await place()).gap).toBe(before.gap);
});

test("the wheel zooms in proportion to its travel", async ({ page }) => {
  await ready(page);
  const zoom = () =>
    page.evaluate(
      () =>
        (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value.model.zoomProperty.value,
    );
  const size = page.viewportSize()!;
  await page.mouse.move(size.width / 2, size.height / 3);
  await page.mouse.wheel(120, 0);
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, -2);
  }
  // 40 px up in all, and nothing for the sideways event.
  await expect.poll(zoom).toBeCloseTo(1.15 ** 0.4, 6);
});

test("a cancelled choice puts the structure menu back", async ({ page }) => {
  await page.route("**/aspirin.mol*", () => undefined); // never answers
  await ready(page);
  await run(page, "load nicotine");
  const menu = page.getByRole("button", { name: /Structure.*Nicotine|Nicotine.*Structure/ });
  await expect(menu).toHaveCount(1);
  await menu.press("Enter");
  await expect(page.getByRole("option", { name: "(opened file)" })).toHaveCount(0);
  await page.getByRole("option", { name: "Aspirin" }).press("Enter");
  await expect(page.getByRole("button", { name: /Aspirin/ })).toHaveCount(1);
  await run(page, "axes on");
  await expect(menu).toHaveCount(1);
});

test("console text keeps its size and scrolls", async ({ page }) => {
  await ready(page);
  await run(page, "help; help; help");
  const layout = () =>
    page.evaluate(() => {
      const view = (window as unknown as SimulationWindow).phet.joist.sim.selectedScreenProperty.value.view;
      const { consoleNode } = view as unknown as ViewerInternals;
      const rows: RichText[] = [];
      const visit = (node: Node) => {
        if (node.constructor.name === "RichText") {
          rows.push(node as RichText);
        }
        node.children.forEach(visit);
      };
      visit(consoleNode);
      const last = rows[rows.length - 1]!;
      return {
        scale: last.getGlobalToLocalMatrix().getScaleVector().x,
        bottom: last.globalBounds.maxY,
        height: consoleNode.height,
      };
    });
  const before = await layout();
  await page.getByRole("button", { name: "Scroll script output up" }).press("Enter");
  const scrolled = await layout();
  expect(scrolled.bottom).toBeGreaterThan(before.bottom);
  await run(page, "help; help");
  const after = await layout();
  expect(after.scale).toBeCloseTo(before.scale, 6);
  expect(after.bottom).toBeCloseTo(before.bottom, 1);
  expect(after.height).toBeLessThanOrEqual(100);
});
