import { STRUCTURE_INFO_PANEL_SETTINGS } from "../../MolScopeConstants.js";
/**
 * StructureInfoPanel.ts
 *
 * The left-hand panel: what is loaded (title, formula, molar mass, counts, cell
 * parameters, where secondary structure came from), the mouse mode with a one-line
 * hint, select-all / select-none, the identified atom, and the measurement list. Everything is rebuilt from model Properties, so script
 * commands and clicks update it the same way.
 */

import { Multilink } from "scenerystack/axon";
import { toFixed } from "scenerystack/dot";
import { StringUtils } from "scenerystack/phetcommon";
import { HBox, HSeparator, RichText, VBox } from "scenerystack/scenery";
import { StringManager } from "../../i18n/StringManager.js";
import MolScopeColors from "../../MolScopeColors.js";
import { MolScopePanel } from "../MolScopePanel.js";
import { hillFormula, molarMass } from "../model/Composition.js";
import { NEEDED_PICKS, PickingMode, type PickingModeValue } from "../model/ScriptEngine.js";
import { SecondaryStructureSource, type Structure, type StructureWarning } from "../model/Structure.js";
import { LoadState, type LoadStateValue, type ViewerModel } from "../model/ViewerModel.js";
import { CONTROL_FONT, heading, pushButton, radioGroup, SMALL_FONT } from "./ControlFactory.js";
import { disposeSubtree } from "./disposeSubtree.js";
import {
  formatAtomDescription,
  formatLoadError,
  formatMeasurement,
  formatPosition,
  structureDisplayName,
} from "./formatters.js";
import { escapeHtml, toPlainText } from "./richTextMarkup.js";

/** Measurements listed before older ones scroll off. */
const MAX_LISTED_MEASUREMENTS: number = STRUCTURE_INFO_PANEL_SETTINGS.MAX_LISTED_MEASUREMENTS;

export class StructureInfoPanel extends MolScopePanel {
  private readonly disposeStructureInfoPanel: () => void;

  public constructor(model: ViewerModel, width: number, modes: readonly PickingModeValue[]) {
    const strings = StringManager.getInstance();
    const info = strings.getInfoStrings();
    const controls = strings.getControlStrings();
    const hints = strings.getHintStrings();
    const modeNames = strings.getPickingModeStrings();
    const a11y = strings.getCommonA11yStrings();
    const inner = width - 24;

    const titleText = new RichText("", {
      font: heading(controls.structureStringProperty, inner).font,
      fill: MolScopeColors.textColorProperty,
      lineWrap: inner,
      maxHeight: STRUCTURE_INFO_PANEL_SETTINGS.TITLE_TEXT_MAX_HEIGHT,
    });
    const detailsText = new RichText("", {
      font: CONTROL_FONT,
      fill: MolScopeColors.textColorProperty,
      lineWrap: inner,
      leading: 3,
    });
    const statusText = new RichText("", {
      font: SMALL_FONT,
      fill: MolScopeColors.mutedTextColorProperty,
      lineWrap: inner,
    });

    const modeGroup = radioGroup(
      model.pickingModeProperty,
      modes.map((mode) => ({ value: mode, label: modeNames[`${mode}StringProperty`] })),
      a11y.pickingModeStringProperty,
      inner - 20,
    );
    const hintText = new RichText("", {
      font: SMALL_FONT,
      fill: MolScopeColors.mutedTextColorProperty,
      lineWrap: inner,
    });
    const pickText = new RichText("", { font: SMALL_FONT, fill: MolScopeColors.textColorProperty, lineWrap: inner });
    const measurementText = new RichText("", {
      font: SMALL_FONT,
      fill: MolScopeColors.measurementColorProperty,
      lineWrap: inner,
      leading: 2,
    });
    const clearButton = pushButton(controls.clearMeasurementsStringProperty, () => model.clearMeasurements());
    const announceSelection = () => {
      const count = model.displayState?.selectedCount() ?? 0;
      this.addAccessibleResponse(StringUtils.fillIn(info.selectedStringProperty.value, { count }));
    };
    // Every menu edits only the selection, so offer a way back to "all" (and an empty start for Select mode).
    const selectionButtons = new HBox({
      spacing: STRUCTURE_INFO_PANEL_SETTINGS.SELECTION_BUTTONS_SPACING,
      justify: "left",
      children: [
        pushButton(controls.selectAllStringProperty, () => {
          model.selectAll();
          announceSelection();
        }),
        pushButton(controls.selectNoneStringProperty, () => {
          model.selectNone();
          announceSelection();
        }),
      ],
    });

    const updateSummary = () => {
      const structure = model.structure;
      const state = model.displayState;
      const loading = model.loadStateProperty.value === LoadState.LOADING;
      const error = model.loadStateProperty.value === LoadState.ERROR;
      const status = loading
        ? info.loadingStringProperty.value
        : error
          ? StringUtils.fillIn(info.loadErrorStringProperty.value, {
              reason: formatLoadError(model.loadErrorProperty.value),
            })
          : "";
      statusText.string = escapeHtml(status);
      statusText.visible = loading || error;
      // Scenery cannot place an empty paragraph, so empty text becomes null, here and below.
      statusText.accessibleParagraph = status || null;
      if (!(structure && state)) {
        titleText.string = info.noStructureStringProperty.value;
        titleText.accessibleParagraph = info.noStructureStringProperty.value;
        detailsText.string = "";
        detailsText.accessibleParagraph = null;
        return;
      }
      const title = structureDisplayName(model);
      titleText.string = escapeHtml(title);
      titleText.accessibleParagraph = title || null;
      const lines = buildSummaryLines(structure, state, model, info);
      const selected = state.selectedCount();
      const partial = selected !== state.atomCount;
      detailsText.string = lines.join("<br>");
      detailsText.accessibleParagraph = lines.map(toPlainText).join("; ");
      selectionButtons.visible = partial || model.pickingModeProperty.value === PickingMode.SELECT;
    };

    const updatePicking = () => {
      const mode = model.pickingModeProperty.value;
      const hint = hints[`${mode}StringProperty`].value;
      hintText.string = escapeHtml(hint);
      hintText.accessibleParagraph = hint;
      const structure = model.structure;
      const needed = NEEDED_PICKS[mode];
      const pending = model.pendingPicksProperty.value;
      const picked = model.pickedAtomProperty.value;
      const lines: string[] = [];
      if (needed && pending.length > 0) {
        lines.push(StringUtils.fillIn(info.picksStringProperty.value, { count: pending.length, needed }));
      }
      if (structure && picked !== null && mode !== PickingMode.ROTATE) {
        lines.push(escapeHtml(formatAtomDescription(structure, picked)));
        lines.push(formatPosition(model.currentPositions(), picked));
      }
      pickText.string = lines.join("<br>");
      pickText.accessibleParagraph = lines.map(toPlainText).join("; ") || null;
      pickText.visible = lines.length > 0;
      const measurements = model.measurementsProperty.value;
      const atoms = model.structure?.atoms ?? [];
      const listed = measurements.slice(-MAX_LISTED_MEASUREMENTS).map((m) => {
        const names = m.atoms.map((i) => atoms[i]?.name ?? "?").join("–");
        return `${escapeHtml(names)}: ${formatMeasurement(m.atoms.length, model.measurementValue(m))}`;
      });
      measurementText.string = listed.join("<br>");
      measurementText.accessibleParagraph = StringUtils.fillIn(a11y.measurementListStringProperty.value, {
        list: listed.map(toPlainText).join("; "),
      });
      measurementBox.visible = measurements.length > 0;
    };

    const measurementBox = new VBox({
      align: "left",
      spacing: STRUCTURE_INFO_PANEL_SETTINGS.MEASUREMENT_BOX_SPACING,
      children: [heading(controls.measurementsStringProperty, inner), measurementText, clearButton],
    });

    const summaryMultilink = Multilink.multilinkAny(
      [
        model.structureProperty,
        model.entryIdProperty,
        model.displayRevisionProperty,
        model.loadStateProperty,
        model.loadErrorProperty,
        model.frameIndexProperty,
        model.pickingModeProperty,
        // Every string the summary reads, so none lags behind a change of language.
        ...Object.values(info),
        ...Object.values(strings.getParseErrorStrings()),
        ...Object.values(strings.getLibraryNameStrings()),
      ],
      updateSummary,
    );
    const pickingMultilink = Multilink.multilinkAny(
      [
        model.pickingModeProperty,
        model.pendingPicksProperty,
        model.pickedAtomProperty,
        model.measurementsProperty,
        model.structureProperty,
        model.frameIndexProperty,
        model.vibrationTimeProperty,
        model.vibrationProperty,
        a11y.measurementListStringProperty,
        ...Object.values(hints),
        ...Object.values(info),
        ...Object.values(strings.getUnitStrings()),
      ],
      updatePicking,
    );

    const content = new VBox({
      align: "left",
      spacing: STRUCTURE_INFO_PANEL_SETTINGS.CONTENT_SPACING,
      stretch: true,
      children: [
        titleText,
        statusText,
        detailsText,
        new HSeparator({ stroke: MolScopeColors.panelBorderColorProperty }),
        heading(controls.mouseStringProperty, inner),
        modeGroup,
        hintText,
        selectionButtons,
        pickText,
        measurementBox,
      ],
    });
    super(content, { minWidth: width, maxWidth: width });

    // A failed load leaves the picture unchanged, and one with warnings looks normal, so say both aloud.
    const announceLoadError = (state: LoadStateValue) => {
      if (state === LoadState.ERROR) {
        this.addAccessibleResponse(
          StringUtils.fillIn(info.loadErrorStringProperty.value, {
            reason: formatLoadError(model.loadErrorProperty.value),
          }),
        );
      }
    };
    const announceWarnings = (structure: Structure | null) => {
      this.addAccessibleResponse((structure?.warnings ?? []).map((w) => formatWarning(w, info)).join(" "));
    };
    model.loadStateProperty.lazyLink(announceLoadError);
    model.structureProperty.lazyLink(announceWarnings);

    this.disposeStructureInfoPanel = () => {
      summaryMultilink.dispose();
      pickingMultilink.dispose();
      model.loadStateProperty.unlink(announceLoadError);
      model.structureProperty.unlink(announceWarnings);
      disposeSubtree(content);
    };
  }

  public override dispose(): void {
    super.dispose();
    this.disposeStructureInfoPanel();
  }
}

type InfoStrings = ReturnType<StringManager["getInfoStrings"]>;

function formatWarning(warning: StructureWarning, info: InfoStrings): string {
  return StringUtils.fillIn(info[`${warning.key}StringProperty`].value, warning);
}

function buildSummaryLines(
  structure: NonNullable<ViewerModel["structure"]>,
  state: NonNullable<ViewerModel["displayState"]>,
  model: ViewerModel,
  info: InfoStrings,
): string[] {
  const lines: string[] = [];
  pushCompositionLines(lines, structure, info);
  lines.push(
    StringUtils.fillIn(info.atomsBondsStringProperty.value, {
      atoms: structure.atoms.length,
      bonds: structure.bonds.length,
    }),
  );
  pushBiomoleculeLines(lines, structure, info);
  pushSecondaryStructureLine(lines, structure, info);
  pushCellLines(lines, structure, info);
  pushFrameCommentLine(lines, structure, model);
  lines.push(...structure.warnings.map((warning) => escapeHtml(formatWarning(warning, info))));
  const selected = state.selectedCount();
  if (selected !== state.atomCount) {
    lines.push(StringUtils.fillIn(info.selectedStringProperty.value, { count: selected }));
  }
  return lines;
}

function pushCompositionLines(
  lines: string[],
  structure: NonNullable<ViewerModel["structure"]>,
  info: InfoStrings,
): void {
  if (structure.isBiomolecule || structure.unitCell) {
    return;
  }
  const formula = hillFormula(structure)
    .map((t) => (t.count === 1 ? t.symbol : `${t.symbol}<sub>${t.count}</sub>`))
    .join("");
  lines.push(formula);
  lines.push(StringUtils.fillIn(info.molarMassStringProperty.value, { value: toFixed(molarMass(structure), 2) }));
}

function pushBiomoleculeLines(
  lines: string[],
  structure: NonNullable<ViewerModel["structure"]>,
  info: InfoStrings,
): void {
  if (!structure.isBiomolecule) {
    return;
  }
  lines.push(
    StringUtils.fillIn(info.residuesChainsStringProperty.value, {
      residues: structure.residues.filter((r) => r.leadAtom >= 0).length,
      chains: new Set(structure.atoms.map((a) => a.chain)).size,
    }),
  );
}

function pushSecondaryStructureLine(
  lines: string[],
  structure: NonNullable<ViewerModel["structure"]>,
  info: InfoStrings,
): void {
  if (structure.secondaryStructureSource === SecondaryStructureSource.NONE) {
    return;
  }
  const source =
    structure.secondaryStructureSource === SecondaryStructureSource.FILE
      ? info.secondaryStructureFromFileStringProperty.value
      : info.secondaryStructureEstimatedStringProperty.value;
  lines.push(escapeHtml(source));
}

function pushCellLines(lines: string[], structure: NonNullable<ViewerModel["structure"]>, info: InfoStrings): void {
  const cell = structure.unitCell;
  if (!(cell && structure.format === "CIF")) {
    return;
  }
  const p = cell.parameters;
  lines.push(
    StringUtils.fillIn(info.cellStringProperty.value, {
      a: toFixed(p.a, 3),
      b: toFixed(p.b, 3),
      c: toFixed(p.c, 3),
    }),
    StringUtils.fillIn(info.cellAnglesStringProperty.value, {
      alpha: toFixed(p.alpha, 1),
      beta: toFixed(p.beta, 1),
      gamma: toFixed(p.gamma, 1),
    }),
  );
  if (cell.spaceGroup) {
    lines.push(StringUtils.fillIn(info.spaceGroupStringProperty.value, { name: escapeHtml(cell.spaceGroup) }));
  }
}

function pushFrameCommentLine(
  lines: string[],
  structure: NonNullable<ViewerModel["structure"]>,
  model: ViewerModel,
): void {
  // Trajectories and vibration files name each frame (e.g. "Water: bend, 1595 cm^-1").
  const comment = model.currentFrame?.comment ?? "";
  if (structure.frames.length > 1 && comment) {
    lines.push(`<i>${escapeHtml(comment.replace(/\^-1/g, "⁻¹"))}</i>`);
  }
}
