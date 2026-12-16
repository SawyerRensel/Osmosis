/**
 * Pan/zoom viewport math for the mind map.
 *
 * The map has always described its viewport as an SVG `viewBox` — an
 * (x, y, w, h) rectangle in node coordinates that the browser fits into the
 * SVG's box, and panning is a rewrite of that rectangle.
 *
 * That does not work in WKWebView. WebKit re-transforms SVG geometry on every
 * `viewBox` change, but a `<foreignObject>` descendant it has promoted to its
 * own compositing layer keeps the backing it was first given, in document
 * coordinates. The layer strands: node bodies stay welded to the screen at the
 * position and the scale they first painted at while the map slides away
 * underneath them. Since every node body in this view is HTML inside a
 * `<foreignObject>`, and Obsidian's markdown styles promote plenty of them
 * (callouts blend, code fences and callout bodies scroll, reveals animate),
 * there is no list of CSS properties to suppress that stays complete.
 *
 * So on iOS the map moves with a CSS transform instead. A CSS transform on an
 * ancestor is applied to descendant layers by the compositor — that is the
 * ordinary accelerated-scrolling contract, and it is the same thing Obsidian's
 * own Canvas does: `.canvas` is `transform-origin: 0 0` and its
 * `translate(...) scale(...)` is written from JS while `.canvas-wrapper` does
 * the clipping.
 *
 * These functions convert the one description into the other. The fit is
 * defined to reproduce `preserveAspectRatio="xMidYMid meet"` — the default the
 * SVG has always been painted with — so both paths put every pixel in the same
 * place and the rest of the view can keep reasoning in `viewBox` terms.
 */

import type { WheelSource } from "./cosmos/wheel-input";

export interface ViewBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** A viewport's box in client (screen) coordinates. */
export interface ViewportBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface ViewBoxFit {
	/** Client pixels per node-coordinate unit. */
	scale: number;
	/** Slack on each axis, in client pixels, from centring the scaled box. */
	offsetX: number;
	offsetY: number;
}

/**
 * How a `viewBox` resolves inside a viewport of this size, under
 * `preserveAspectRatio="xMidYMid meet"`.
 */
export function viewBoxFit(
	viewBox: ViewBox,
	viewport: { width: number; height: number },
): ViewBoxFit {
	// Both boxes are degenerate while the view is still laying out — during the
	// first render, and on mobile whenever the pane is collapsed. The identity
	// leaves the map where it is instead of collapsing it to a point or
	// dividing by zero further down.
	if (viewBox.w <= 0 || viewBox.h <= 0) {
		return { scale: 1, offsetX: 0, offsetY: 0 };
	}
	if (viewport.width <= 0 || viewport.height <= 0) {
		return { scale: 1, offsetX: 0, offsetY: 0 };
	}

	// `meet` scales uniformly by the tighter of the two ratios; `xMidYMid`
	// centres whatever slack the looser axis is left with. The view keeps the
	// two aspect ratios equal (`handleContainerResize` derives w and h from the
	// container at the current zoom), so in practice both offsets are 0 and the
	// scale is the zoom — but reproducing the full rule means the transform
	// path cannot drift from the viewBox path if that ever stops holding.
	const scale = Math.min(
		viewport.width / viewBox.w,
		viewport.height / viewBox.h,
	);
	return {
		scale,
		offsetX: (viewport.width - viewBox.w * scale) / 2,
		offsetY: (viewport.height - viewBox.h * scale) / 2,
	};
}

/**
 * The CSS transform that paints `viewBox` into a viewport-sized element whose
 * own coordinate system is 1:1 with node coordinates — an `<svg>` carrying no
 * `viewBox` attribute of its own.
 *
 * Requires `transform-origin: 0 0` on the element, and requires it not to clip
 * at its own bounds: the visible region is no longer the element's box, so the
 * clipping belongs to a host around it.
 */
export function viewBoxTransform(
	viewBox: ViewBox,
	viewport: { width: number; height: number },
): string {
	const { scale, offsetX, offsetY } = viewBoxFit(viewBox, viewport);
	const tx = offsetX - viewBox.x * scale;
	const ty = offsetY - viewBox.y * scale;
	return `translate(${String(tx)}px, ${String(ty)}px) scale(${String(scale)})`;
}

/**
 * Client (screen) coordinates → node coordinates. The exact inverse of
 * {@link viewBoxTransform}, and equal to what `SVGSVGElement.getScreenCTM()`
 * returns on the viewBox path.
 */
export function clientToUser(
	viewBox: ViewBox,
	viewport: ViewportBox,
	clientX: number,
	clientY: number,
): { x: number; y: number } {
	const { scale, offsetX, offsetY } = viewBoxFit(viewBox, viewport);
	return {
		x: viewBox.x + (clientX - viewport.left - offsetX) / scale,
		y: viewBox.y + (clientY - viewport.top - offsetY) / scale,
	};
}

/**
 * Node coordinates → client (screen) coordinates. Only used by tests and by
 * anything that needs to check the two paths agree; the view itself reads
 * screen positions off the DOM, which already carries the transform.
 */
export function userToClient(
	viewBox: ViewBox,
	viewport: ViewportBox,
	userX: number,
	userY: number,
): { x: number; y: number } {
	const { scale, offsetX, offsetY } = viewBoxFit(viewBox, viewport);
	return {
		x: viewport.left + offsetX + (userX - viewBox.x) * scale,
		y: viewport.top + offsetY + (userY - viewBox.y) * scale,
	};
}

/**
 * A 2D transform on the layer that holds the map: `translate(tx, ty)
 * scale(scale)` about the layer's top-left corner.
 */
export interface LayerTransform {
	tx: number;
	ty: number;
	scale: number;
}

/**
 * How far a layer scale may sit from 1 and still count as a pure translation.
 * Zooming out and back in by wheel steps lands near 1, not on it.
 */
const SCALE_EPSILON = 1e-6;

/**
 * The layer transform that moves what was painted for `painted` to where
 * `live` puts it (T87).
 *
 * Every `viewBox` change repaints every drawn node — measured at ~0.05–0.08 ms
 * per node, the whole frame on a large map — while moving a composited layer
 * repaints nothing. So the view paints the map once for `painted` and shows
 * `live` by transforming the layer; this is the transform. Both boxes resolve
 * under the same `xMidYMid meet` rule as {@link viewBoxFit}, so a point painted
 * at user `u` lands exactly where `live` would have painted it.
 *
 * A pure translation (scale 1) is rounded to whole device pixels: a layer
 * drawn at a fractional offset is resampled, which is the soft text this
 * scheme exists to avoid. The error is under half a device pixel and does not
 * accumulate, because the transform is always recomputed from the two boxes.
 */
export function layerTransform(
	painted: ViewBox,
	live: ViewBox,
	viewport: { width: number; height: number },
	devicePixelRatio = 1,
): LayerTransform {
	const from = viewBoxFit(painted, viewport);
	const to = viewBoxFit(live, viewport);
	let scale = to.scale / from.scale;
	if (Math.abs(scale - 1) < SCALE_EPSILON) scale = 1;
	let tx = to.offsetX + (painted.x - live.x) * to.scale - from.offsetX * scale;
	let ty = to.offsetY + (painted.y - live.y) * to.scale - from.offsetY * scale;
	if (scale === 1) {
		const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
		tx = Math.round(tx * dpr) / dpr;
		ty = Math.round(ty * dpr) / dpr;
	}
	return { tx, ty, scale };
}

/** {@link LayerTransform} as a CSS `transform` value; the identity is `""`. */
export function layerTransformCss({ tx, ty, scale }: LayerTransform): string {
	if (tx === 0 && ty === 0 && scale === 1) return "";
	const translate = `translate(${String(tx)}px, ${String(ty)}px)`;
	return scale === 1 ? translate : `${translate} scale(${String(scale)})`;
}

/**
 * Whether the view may show a move by transforming the painted layer, or must
 * repaint the map for the new `viewBox` (T87):
 *
 * - `"translate"`: the zoom is unchanged. Moving the layer is free and the
 *   raster is shown 1:1, so it never needs repainting for the move itself.
 * - `"shrink"`: zoomed out. The raster is shown smaller than it was drawn —
 *   minified, so still sharp — and is repainted 1:1 once the gesture pauses.
 * - `"repaint"`: zoomed in. Showing the raster larger than it was drawn
 *   would blur the text, which is never acceptable, so it repaints now.
 */
export function moveKind(transform: LayerTransform): "translate" | "shrink" | "repaint" {
	if (transform.scale === 1) return "translate";
	return transform.scale < 1 ? "shrink" : "repaint";
}

/** Zoom per px of wheel delta for a pinch or Ctrl + wheel (ln of the factor). */
export const PINCH_ZOOM_GAIN = 0.002;

/** One wheel event, as `wheelMove` reads it. */
export interface WheelDelta {
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
}

/** What one wheel event does to the 2D map: scroll it by screen px, or zoom it by ln of the factor. */
export type WheelMove = { kind: "pan"; x: number; y: number } | { kind: "zoom"; logZoom: number };

/**
 * What a wheel event does to the mind map (T143), the way Obsidian Canvas
 * reads it:
 *
 * - Ctrl or Cmd + wheel zooms around the cursor, and so does a touchpad pinch,
 *   which Chromium sends as a Ctrl + wheel. Scrolling up (negative `deltaY`)
 *   zooms in, at `PINCH_ZOOM_GAIN`.
 * - Anything else scrolls the map by the event's deltas, both axes together,
 *   so a diagonal swipe pans diagonally. Shift + a mouse wheel scrolls
 *   sideways; Chromium may already have moved it to `deltaX`, so the axes are
 *   swapped only when `deltaX` is 0.
 *
 * Lines and pages are taken as 16 and 100 px, as OrbitControls does.
 */
export function wheelMove(e: WheelDelta): WheelMove {
	const unit = wheelUnitPx(e.deltaMode);
	const dx = e.deltaX * unit;
	const dy = e.deltaY * unit;
	if (e.ctrlKey || e.metaKey) return { kind: "zoom", logZoom: -dy * PINCH_ZOOM_GAIN };
	if (e.shiftKey && dx === 0) return { kind: "pan", x: dy, y: 0 };
	return { kind: "pan", x: dx, y: dy };
}

/** Screen px per unit of a wheel delta: lines and pages are taken as 16 and 100 px. */
function wheelUnitPx(deltaMode: number): number {
	return deltaMode === 1 ? 16 : deltaMode === 2 ? 100 : 1;
}

/**
 * The smallest wheel event, in screen px, that is eased in rather than applied
 * at once. A mouse notch is 100 or 120 px, about 53 on Linux, or those over
 * the display scale (about 27 for Linux at 200%). A touchpad's first event
 * of a careful move is a few px.
 */
export const WHEEL_NOTCH_MIN_PX = 20;

/**
 * Whether wheel event `e` glides in, as a mouse wheel's notch, rather than
 * moving the map at once (T143). A touchpad's events never glide: the map
 * follows the fingers 1:1 and stops where they stop.
 *
 * `WheelClassifier` calls a gesture's first event or two a wheel until a
 * second axis or a fine step shows, so its verdict alone would glide the start
 * of every touchpad move. A notch is big, though, so a small event moves at
 * once whatever the classifier says: a careful touchpad move is 1:1 from its
 * first event, and a small wheel step (macOS's 4 px, a high-resolution
 * wheel's fraction) is too small for a glide to matter.
 */
export function wheelGlides(e: Pick<WheelDelta, "deltaX" | "deltaY" | "deltaMode">, source: WheelSource): boolean {
	if (source !== "wheel") return false;
	return Math.hypot(e.deltaX, e.deltaY) * wheelUnitPx(e.deltaMode) >= WHEEL_NOTCH_MIN_PX;
}
