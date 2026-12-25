import { SCRIPT_CONSOLE_NODE_SETTINGS } from "../../MolScopeConstants.js";
/**
 * ScriptConsoleNode.ts
 *
 * Jmol's script console, docked under the viewer: a text field (a real DOM
 * <input>, so typing, paste and IME work natively) with command history on the
 * up/down arrows, above the scrolling output ({@link ConsoleOutputNode}).
 */

import { Multilink } from "scenerystack/axon";
import type { Bounds2 } from "scenerystack/dot";
import { DOM, HBox, VBox } from "scenerystack/scenery";
import { StringManager } from "../../i18n/StringManager.js";
import MolScopeColors from "../../MolScopeColors.js";
import { MolScopePanel } from "../MolScopePanel.js";
import { ScriptMessageKey } from "../model/ScriptEngine.js";
import type { ConsoleLine, ViewerModel } from "../model/ViewerModel.js";
import { ConsoleOutputNode } from "./ConsoleOutputNode.js";
import { CONTROL_FONT, heading, pushButton } from "./ControlFactory.js";
import { disposeSubtree } from "./disposeSubtree.js";
import { formatScriptMessage } from "./formatters.js";

/** Commands remembered for the up/down history. */
const HISTORY_SIZE: number = SCRIPT_CONSOLE_NODE_SETTINGS.HISTORY_SIZE;

export class ScriptConsoleNode extends MolScopePanel {
  private readonly setValue: (value: string) => void;
  private readonly disposeScriptConsoleNode: () => void;

  public constructor(model: ViewerModel, bounds: Bounds2) {
    const strings = StringManager.getInstance();
    const controls = strings.getControlStrings();
    const inner = bounds.width - 24;

    // The visible field. Scenery marks its rendered layers aria-hidden, so this element is for
    // pointer users only and stays out of the tab order. Keyboard and screen-reader users get the
    // parallel-DOM <input> on the same node; the two mirror each other's value.
    const input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.tabIndex = -1;
    const inputNode = new DOM(input, {
      allowInput: true,
      tagName: "input",
      inputType: "text",
      accessibleName: strings.getCommonA11yStrings().consoleInputStringProperty,
    });
    // Scenery only writes inputValue to its element when it changes, so keep it current on every keystroke.
    const setValue = (value: string) => {
      input.value = value;
      inputNode.inputValue = value;
    };
    const history: string[] = [];
    let historyIndex = 0;

    const run = () => {
      const script = input.value.trim();
      if (script === "") {
        return;
      }
      history.push(script);
      if (history.length > HISTORY_SIZE) {
        history.shift();
      }
      historyIndex = history.length;
      setValue("");
      model.runScript(script).catch(() => undefined);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        run();
      } else if (event.key === "ArrowUp" && historyIndex > 0) {
        historyIndex--;
        setValue(history[historyIndex] ?? "");
        event.preventDefault();
      } else if (event.key === "ArrowDown") {
        historyIndex = Math.min(history.length, historyIndex + 1);
        setValue(history[historyIndex] ?? "");
        event.preventDefault();
      }
    };
    input.addEventListener("input", () => setValue(input.value));
    // Raw DOM keydown on the native <input> is intentional: script typing, Enter/ArrowUp/ArrowDown
    // history, and stopPropagation() isolate console keystrokes from Scenery's global hotkeys.
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      handleKey(event);
    });
    input.addEventListener("keyup", (event) => event.stopPropagation());
    inputNode.addInputListener({
      input: (event) => {
        const target = event.domEvent?.target;
        if (target instanceof HTMLInputElement) {
          setValue(target.value);
        }
      },
      keydown: (event) => {
        if (event.domEvent) {
          handleKey(event.domEvent);
        }
      },
    });

    const runButton = pushButton(controls.runStringProperty, run);
    const inputWidth = inner - runButton.width - 70;

    const output = new ConsoleOutputNode(model.consoleLinesProperty, inner);

    const styleMultilink = Multilink.multilink(
      [
        MolScopeColors.controlSurfaceColorProperty,
        MolScopeColors.controlSurfaceTextColorProperty,
        MolScopeColors.panelBorderColorProperty,
        controls.consolePlaceholderStringProperty,
      ],
      (surface, text, border, placeholder) => {
        input.placeholder = placeholder;
        Object.assign(input.style, {
          width: `${inputWidth}px`,
          height: "22px",
          boxSizing: "border-box",
          font: `13px ${CONTROL_FONT.family}`,
          fontFamily: "ui-monospace, Menlo, Consolas, monospace",
          padding: "2px 6px",
          border: `1px solid ${border.toCSS()}`,
          borderRadius: "4px",
          background: surface.toCSS(),
          color: text.toCSS(),
          outline: "none",
        });
        inputNode.invalidateDOM();
      },
    );

    // Announce results as they arrive. The viewer announces new measurements and the info panel failed loads.
    const announceNewMessages = (lines: readonly ConsoleLine[], previous: readonly ConsoleLine[] | null) => {
      const seen = new Set(previous);
      const texts = lines
        .filter((line) => !seen.has(line))
        .flatMap((line) => (line.kind === "message" ? [line.message] : []))
        .filter(({ key }) => key !== ScriptMessageKey.MEASURED && key !== ScriptMessageKey.LOAD_FAILED)
        .map(formatScriptMessage);
      this.addAccessibleResponse(texts.join(" "));
    };

    const content = new VBox({
      align: "left",
      spacing: SCRIPT_CONSOLE_NODE_SETTINGS.CONTENT_SPACING,
      children: [
        new HBox({
          spacing: SCRIPT_CONSOLE_NODE_SETTINGS.CONTENT_ITEM_1_SPACING,
          children: [
            heading(controls.consoleStringProperty, SCRIPT_CONSOLE_NODE_SETTINGS.CONSOLE_HEADING_MAX_WIDTH),
            inputNode,
            runButton,
          ],
        }),
        output,
      ],
    });
    super(content, {
      minWidth: bounds.width,
      maxWidth: bounds.width,
      yMargin: SCRIPT_CONSOLE_NODE_SETTINGS.CONSTRUCTOR_Y_MARGIN,
      left: bounds.minX,
      top: bounds.minY,
    });
    this.setValue = setValue;
    model.consoleLinesProperty.lazyLink(announceNewMessages);

    this.disposeScriptConsoleNode = () => {
      styleMultilink.dispose();
      model.consoleLinesProperty.unlink(announceNewMessages);
      disposeSubtree(content);
    };
  }

  /** Clears the typed text (Reset All). */
  public reset(): void {
    this.setValue("");
  }

  public override dispose(): void {
    super.dispose();
    this.disposeScriptConsoleNode();
  }
}
