# MolScope — Implementation Notes

Architecture, rendering and invariants for maintainers. What the viewer computes (bonding rules,
measurements, script language) is in [model.md](model.md).

## Architecture

```
src/
  MolScopeColors.ts, MolScopeConstants.ts, MolScopeNamespace.ts
  preferences/
    MolScopePreferencesModel.ts, MolScopePreferencesNode.ts
    molScopeQueryParameters.ts   (?perspective= boolean, default true)
  common/
    model/          pure data + algorithms (parsers, bonding, selection, scripts, geometry)
      ViewerModel.ts             the only reactive (axon) class; implements ScriptTarget
    view/           renderer, viewer node, panels, console, shared screen view
  molecules/        MoleculesScreen, model/, view/ (39 small molecules in 5 collections)
  biomolecules/     BiomoleculesScreen, model/, view/ (8 PDB structures)
  crystals/         CrystalsScreen, model/, view/ (12 COD crystals)
```

`ViewerModel` is the single entry point for every user action. The control panel, the mouse
modes, the keyboard cursor and `ScriptEngine` all call its methods, so there is one code path per
operation. `ScriptEngine` never formats text: `ScriptMessage` is a discriminated union tying each
`ScriptMessageKey` to its typed `args` object (`{ key, args, isError }`), and
`formatters.formatScriptMessage` localises it without untyped casts. Likewise, viewer option labels
(styles, colour schemes, groups, library names in `ViewerControlPanel.ts` and
`createCurrentDetailsProperty.ts`), picking-mode strings (`StructureInfoPanel.ts`), and canvas
`OverlayColors` (`MoleculeViewerNode.ts`) are statically typed against `StringManager` and
`MolScopeColors`.

## Key design decisions

- **One mutation path.** Menus, mouse modes, the keyboard cursor and scripts all call
  `ViewerModel` methods, so a feature added to the menu is scriptable and vice versa.
- **Canvas painter's algorithm, not WebGL.** Close to Jmol's software renderer, fast enough for
  haemoglobin (see *Rendering*), and it keeps the single-file build dependency-free.
- **Raw input listener** on the viewer instead of `DragListener` (see *Input*).
- **Validate before install.** Parsers and `setStructure` reject nonfinite coordinates and
  incompatible frames, so a bad import never replaces the loaded structure.
- **Supersede, don't queue.** A newer script, load or Reset All cancels everything still pending
  from an older one (see *Data loading*).

## Rendering

`MoleculeRenderer` is a painter's-algorithm renderer on a 2D canvas, close to how Jmol's own
software renderer works:

1. **Project.** Rotate each atom about the rotation centre (`Rotation3`, row-major, composed on
   the left so drags turn about screen axes), apply perspective f = D / (D − z) with D = 3 × the
   bounding radius (Jmol's `cameraDepth`), scale so the bounding sphere fits the viewport at zoom 1.
2. **Build primitives** into a pooled item list, each tagged with view-space depth: spheres,
   bond halves (split at the midpoint when the end colours differ; multiple bonds offset
   perpendicular in screen space; trimmed to start at the sphere surface), ribbon quads, tubes,
   polyhedron faces, dashed hydrogen bonds.
3. **Sort** back to front and paint. Spheres are `drawImage` of a radial-gradient sprite cached
   per colour (flushed past 512 colours, for continuous schemes). Cylinders are three concentric
   strokes (rim, body, highlight). Ribbons are flat quads shaded by |n·z|.
4. **Overlays** on top: halos, pick rings, labels, measurements, unit cell, axis gizmo.

Hemoglobin (4,779 atoms) holds ~50–60 fps while spinning in every style in headless Chromium.
The painter's algorithm is approximate where large primitives interpenetrate (a long bond through
a big sphere); Jmol's z-buffer is exact. The trims at sphere surfaces hide most of it.

The last projection is kept for picking (`pick(x, y)` returns the front-most atom whose disc
contains the point, with a 6 px minimum so wireframe atoms stay clickable). The tooltip uses it too, so
`MoleculeViewerNode.step()` moves the tooltip on the frame after each paint.

### Cartoons

`CartoonGeometry.buildPolymerPaths` runs once per structure and frame. Consecutive residues with
a lead atom (Cα, or P/C4′ for nucleotides) form runs, broken at chain changes and gaps (> 4.5 Å
Cα–Cα, > 8.5 Å P–P). Each run gets a Catmull–Rom spline with 6 samples per residue. The guide
vector is Cα→O orthogonalised against the tangent and sign-aligned with its predecessor, which is
what makes sheets flat instead of pleated. Interval *k* takes the secondary structure of residue
*k*: helix half-width 1.25 Å, sheet 1.1 Å tapering from 1.8 Å to a point over a strand's last
residue, otherwise a 0.3 Å tube. Nucleic acids draw a tube plus a rung to N1 (purines) / N3
(pyrimidines).

## Input

`MoleculeViewerNode` uses a raw scenery input listener rather than `DragListener` because it needs
modifiers at press time and click-versus-drag detection (4 px slop). During a press it attaches a
listener to the pointer and **always** detaches it on release, cancel and interrupt — touch
pointers are disposed after those events, and scenery asserts if listeners remain (the fuzz test
catches this).

The structure combo box would outgrow the 618 px layout with 39 molecules, so the library is split
into collections: one combo per collection, only one visible, each with its own `Property` whose
value is always one of its items (`custom` when the structure came from elsewhere).

## Script console

The text field is a real `<input>` in a scenery `DOM` node (`allowInput: true`), so typing, paste,
IME and screen readers behave natively. Key events stop propagating so the sim's global hotkeys
don't fire while typing. Up/down walk a 50-command history.

`ConsoleOutputNode` keeps one fixed-size `RichText` per stored line in a clipped, scrolling list, so long
messages never shrink the text. New output scrolls to the end.

## Accessible output

Canvas and `RichText` content is invisible to screen readers, so each has a text counterpart:

- **Paragraphs** (`accessibleParagraph`): title, details, hint, pick, measurements, load errors and the latest
  console messages. Empty text must be `null`: scenery cannot place an empty paragraph.
- **Announcements** (`addAccessibleResponse`), one owner per event so nothing is said twice: the viewer says
  atoms, picks and measurements; the console says script messages except `measured` and `loadFailed`; the info
  panel says failed loads and warnings.

Text built in a listener must depend on every string Property it reads, not one representative: they
change one at a time when the language changes.

## Data loading

Library files are imported with `import.meta.glob("./data/*", { query: "?raw" })`, so Vite emits
one lazily loaded chunk per file and Workbox precaches them for offline use; the single-file build
inlines them. Remote loads go through `RemoteSources.fetchText`, replaceable via
`ViewerModelOptions.fetchText` for tests. A load token discards stale results when loads overlap.
An independent script generation cancels the entire superseded command sequence and its console
output. ScriptEngine marks its own load calls with `fromScript`, so they do not cancel their
parent run; external loads, new scripts and reset invalidate it. Cancellation is distinct from
a successful load or an error shown to the user.

`Structure.cellRange` is the actual three-axis packing state used by the renderer. The scalar
`cellRangeProperty` is only the cubic preset (1–3, or 0 for Custom). Installing a structure syncs
that preset under a guard against recursive loads, and so does a failed or cancelled load, since the
structure on screen has not changed. The structure menus re-sync the same way. Imported CIF text is retained for later
repacking. Custom-row Properties are disposed after the radio controls that observe them.

All parsers reject nonfinite positions/vibration vectors before bonding or display updates;
`setStructure` checks the invariant again for direct callers. Frame compatibility compares
ordered atom identities/charges and canonical bond keys (independent of bond endpoint order).
Translated errors are formatted in the view, while parsers retain machine-readable reasons. The reasons
are a union (`ParseErrorReason`), so one without a `parseErrors` string fails type checking.

The info panel observes vibration time and enable state as well as frame changes. Keyboard
cursor navigation only announces displayed candidates; Enter/Space revalidates visibility so a
hidden old cursor cannot be picked.

## Disposal

Panels dispose their own content after `super.dispose()` with `disposeSubtree` — see the leak
gotcha in `AGENTS.md`. Screen views live for the whole sim and are not disposed.

## Testing

- Vitest: `tests/common/parsers.test.ts` (the four formats, crystal bonding and polyhedra),
  `tests/common/selection.test.ts` (Jmol atom expressions), `tests/common/geometry.test.ts`
  (measurements, `Rotation3`, unit cells), `tests/common/script-engine.test.ts` (commands and
  picking), `tests/common/chemistry.test.ts` (elements, coordination, polyhedra, hydrogen bonds and
  vibration momentum of the library, plus CIF rules), `tests/common/view.test.ts` (menus, notes and
  accessible text), and `tests/common/review-regressions.test.ts` (multi-frame compatibility, coordinate
  validation keeping the active structure, asymmetric packing, superseded scripts).
- `tests/memory-leak.test.ts` covers `MoleculeViewerNode`, `StructureInfoPanel`,
  `ScriptConsoleNode` and `ViewerControlPanel` (in its molecule and crystal configurations).
- `tests/browser/review-regressions.spec.ts` (Chromium): measurements and picked coordinates
  follow vibrating positions; keyboard picking skips hidden atoms; Reset All cancels a delayed
  console script with its later commands and output; packing controls and the cell outline match
  asymmetric scripts and imported CIFs; bad imports keep the loaded molecule and show translated
  errors in every locale.
- `tests/browser/viewer-feedback.spec.ts` (Chromium): language changes at run time, announcements, tooltip
  position, wheel zoom, menus after a cancelled load, and console scrolling.
- The fuzz test is what catches pointer listeners left attached after a touch release (see
  *Input*).
