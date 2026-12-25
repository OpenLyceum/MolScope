import { SCRIPT_CONSOLE_NODE_SETTINGS } from "../../MolScopeConstants.js";
/**
 * ConsoleOutputNode.ts
 *
 * The script console's scrolling output: every stored line at a fixed font size, errors in red. New
 * output scrolls to the end; the arrow buttons and the wheel scroll back. Screen readers get the latest
 * messages as a paragraph.
 */

import { BooleanProperty, Multilink, type TReadOnlyProperty } from "scenerystack/axon";
import { Bounds2 } from "scenerystack/dot";
import { Shape } from "scenerystack/kite";
import { StringUtils } from "scenerystack/phetcommon";
import { Node, Rectangle, RichText, type SceneryEvent, VBox } from "scenerystack/scenery";
import { ArrowButton } from "scenerystack/sun";
import { StringManager } from "../../i18n/StringManager.js";
import MolScopeColors from "../../MolScopeColors.js";
import { FLAT_RECTANGULAR_BUTTON_OPTIONS } from "../MolScopeButtonOptions.js";
import type { ConsoleLine } from "../model/ViewerModel.js";
import { SMALL_FONT } from "./ControlFactory.js";
import { formatScriptMessage } from "./formatters.js";
import { escapeHtml } from "./richTextMarkup.js";
import { wheelPixels } from "./wheel.js";

const HEIGHT: number = SCRIPT_CONSOLE_NODE_SETTINGS.OUTPUT_HEIGHT;
const SCROLL_STEP: number = SCRIPT_CONSOLE_NODE_SETTINGS.SCROLL_STEP;

function lineText(line: ConsoleLine): string {
  return line.kind === "input" ? `$ ${line.text}` : formatScriptMessage(line.message);
}

function lineColorProperty(line: ConsoleLine) {
  if (line.kind === "input") {
    return MolScopeColors.consoleInputColorProperty;
  }
  return line.message.isError ? MolScopeColors.consoleErrorColorProperty : MolScopeColors.consoleTextColorProperty;
}

export class ConsoleOutputNode extends Node {
  private readonly rows = new Map<ConsoleLine, RichText>();
  private readonly list = new VBox({ align: "left", spacing: SCRIPT_CONSOLE_NODE_SETTINGS.OUTPUT_SPACING });
  private readonly textWidth: number;
  /** Distance scrolled back from the newest line, px. */
  private scrollOffset = 0;
  private readonly canScrollUpProperty = new BooleanProperty(false);
  private readonly canScrollDownProperty = new BooleanProperty(false);
  private readonly disposeConsoleOutputNode: () => void;

  public constructor(linesProperty: TReadOnlyProperty<readonly ConsoleLine[]>, width: number) {
    super();
    this.textWidth = width - SCRIPT_CONSOLE_NODE_SETTINGS.SCROLL_BUTTON_WIDTH;
    const strings = StringManager.getInstance();
    const a11y = strings.getCommonA11yStrings();

    const area = new Bounds2(0, 0, this.textWidth, HEIGHT);
    const wheelArea = new Rectangle(area, { fill: "rgba(0,0,0,0)" });
    const viewport = new Node({ children: [wheelArea, this.list], clipArea: Shape.bounds(area), localBounds: area });
    viewport.addInputListener({
      wheel: (event: SceneryEvent<WheelEvent>) => {
        if (event.domEvent) {
          this.scrollBy(-wheelPixels(event.domEvent));
          event.handle();
        }
      },
    });

    const buttonOptions = {
      ...FLAT_RECTANGULAR_BUTTON_OPTIONS,
      arrowWidth: 10,
      arrowHeight: 8,
      xMargin: 4,
      yMargin: 5,
      right: width,
    };
    const upButton = new ArrowButton("up", () => this.scrollBy(SCROLL_STEP), {
      ...buttonOptions,
      top: 0,
      enabledProperty: this.canScrollUpProperty,
      accessibleName: a11y.scrollOutputUpStringProperty,
    });
    const downButton = new ArrowButton("down", () => this.scrollBy(-SCROLL_STEP), {
      ...buttonOptions,
      bottom: HEIGHT,
      enabledProperty: this.canScrollDownProperty,
      accessibleName: a11y.scrollOutputDownStringProperty,
    });
    const paragraph = new Node();
    this.children = [paragraph, viewport, upButton, downButton];
    this.localBounds = new Bounds2(0, 0, width, HEIGHT);

    const updateParagraph = () => {
      const latest = linesProperty.value.slice(-SCRIPT_CONSOLE_NODE_SETTINGS.ACCESSIBLE_MESSAGES);
      paragraph.accessibleParagraph =
        latest.length > 0
          ? StringUtils.fillIn(a11y.recentOutputStringProperty.value, { text: latest.map(lineText).join(" ") })
          : null;
    };
    const linesListener = (lines: readonly ConsoleLine[]) => {
      this.updateRows(lines);
      updateParagraph();
    };
    linesProperty.link(linesListener);

    // Everything formatScriptMessage reads, so earlier lines follow a change of language.
    const stringsMultilink = Multilink.lazyMultilinkAny(
      [
        a11y.recentOutputStringProperty,
        ...Object.values(strings.getScriptMessageStrings()),
        ...Object.values(strings.getParseErrorStrings()),
        ...Object.values(strings.getUnitStrings()),
      ],
      () => {
        for (const [line, row] of this.rows) {
          row.string = escapeHtml(lineText(line));
        }
        this.scrollBy(0);
        updateParagraph();
      },
    );

    this.disposeConsoleOutputNode = () => {
      linesProperty.unlink(linesListener);
      stringsMultilink.dispose();
      upButton.dispose();
      downButton.dispose();
      for (const row of this.rows.values()) {
        row.dispose();
      }
      this.rows.clear();
      this.list.dispose();
      this.canScrollUpProperty.dispose();
      this.canScrollDownProperty.dispose();
    };
  }

  /** Adds rows for new lines, drops rows whose line has left the history, and shows the end. */
  private updateRows(lines: readonly ConsoleLine[]): void {
    const current = new Set(lines);
    const removed = [...this.rows].filter(([line]) => !current.has(line));
    for (const line of lines) {
      if (!this.rows.has(line)) {
        const row = new RichText(escapeHtml(lineText(line)), {
          font: SMALL_FONT,
          fill: lineColorProperty(line),
          lineWrap: this.textWidth,
        });
        this.rows.set(line, row);
      }
    }
    this.list.children = lines.map((line) => this.rows.get(line)).filter((row) => row !== undefined);
    for (const [line, row] of removed) {
      this.rows.delete(line);
      row.dispose();
    }
    this.scrollOffset = 0;
    this.scrollBy(0);
  }

  /** Scrolls back (positive) or forward (negative), px, within the stored output. */
  private scrollBy(distance: number): void {
    const listHeight = this.list.children.length > 0 ? this.list.height : 0;
    const limit = Math.max(0, listHeight - HEIGHT);
    this.scrollOffset = Math.min(limit, Math.max(0, this.scrollOffset + distance));
    if (listHeight > 0) {
      this.list.top = this.scrollOffset - limit;
    }
    this.canScrollUpProperty.value = this.scrollOffset < limit;
    this.canScrollDownProperty.value = this.scrollOffset > 0;
  }

  public override dispose(): void {
    super.dispose();
    this.disposeConsoleOutputNode();
  }
}
