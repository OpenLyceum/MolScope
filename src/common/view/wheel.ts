import { MOLECULE_VIEWER_NODE_SETTINGS } from "../../MolScopeConstants.js";

/**
 * wheel.ts
 *
 * Wheel events differ widely: a mouse sends about 100 px per notch, a trackpad a stream of events of a
 * few pixels each, and some browsers count lines or pages instead. These give every device the same feel.
 */

const { WHEEL_NOTCH, WHEEL_LINE_HEIGHT, ZOOM_STEP } = MOLECULE_VIEWER_NODE_SETTINGS;

type WheelDelta = Pick<WheelEvent, "deltaY" | "deltaMode">;

/** Vertical travel in pixels (positive is down). A page counts as one notch. */
export function wheelPixels({ deltaY, deltaMode }: WheelDelta): number {
  // WheelEvent.DOM_DELTA_PIXEL is 0, DOM_DELTA_LINE 1 and DOM_DELTA_PAGE 2.
  return deltaY * (deltaMode === 0 ? 1 : deltaMode === 1 ? WHEEL_LINE_HEIGHT : WHEEL_NOTCH);
}

/** Zoom factor in proportion to the travel, at most one step per event. Sideways scrolling gives 1. */
export function wheelZoomFactor(event: WheelDelta): number {
  const notches = Math.min(1, Math.max(-1, wheelPixels(event) / WHEEL_NOTCH));
  return ZOOM_STEP ** -notches;
}
