---
title: Mind Map - Scroll pans with momentum
summary: "T143. In the Mindmap layout, two-finger scroll and the mouse wheel pan again (diagonally too), Ctrl + scroll zooms, and mouse/touchpad pan and zoom coast with momentum like touch does."
tags:
  - task
calendar:
  - Optimization
context:
people:
location:
related:
  - "[[Mind map and Cosmos - Trackpad scroll zooms]]"
  - "[[Add inertia for pinch-zoom gesture on Mind Map view]]"
  - "[[Mind Map - 60 fps on Perf 3k]]"
status: To-Do
batch: 18
priority:
progress:
date_created: 2026-12-02T21:24:46.000Z
date_modified: 2026-12-02T21:24:46.000Z
date_start_scheduled:
date_start_actual:
date_end_scheduled:
date_end_actual:
all_day: false
repeat_frequency:
repeat_interval:
repeat_until:
repeat_count:
repeat_byday:
repeat_bymonth:
repeat_bymonthday:
repeat_bysetpos:
repeat_completed_dates:
parent:
children:
blocked_by:
cover:
color:
pull_request:
---
# Mind Map - Scroll pans with momentum (T143)

## What Sawyer asked
> Let's switch two-finger swipe/scroll in Mindmap layout back to panning instead of zooming. Ctrl + two finger swipe/scroll should zoom. Diagonal panning should be supported. Can we also add momentum/inertia/velocity to zooming and panning using the mouse and touchpad just like we have when navigating using the touchscreen?

This partly reverses T123 (batch 16, [[Mind map and Cosmos - Trackpad scroll zooms]]), which made every plain wheel zoom in both views.

## Settled at intake (don't re-ask)
- **Mindmap layout (2D `MindMapView`) only.** Organic and Planets (Cosmos) keep scroll = zoom and click-drag = orbit. Don't touch `CosmosScene`.
- **A plain wheel pans, like Obsidian Canvas.** That covers both a touchpad's two-finger scroll and a mouse wheel, so no mouse-vs-touchpad guess is needed to pick pan or zoom. Read `deltaX` and `deltaY` together, so a diagonal swipe pans diagonally (no axis lock). Shift + mouse wheel pans sideways. Chromium may already turn Shift+wheel into `deltaX`, so swap axes only when `deltaX` is 0.
- **Ctrl (or Cmd) + wheel zooms around the cursor**, and so does a touchpad pinch, which Chromium sends as Ctrl+wheel. Keep `PINCH_ZOOM_GAIN`. `WHEEL_ZOOM_GAIN` / `MAX_WHEEL_DELTA_PX` become orphans if nothing else uses them, so remove them and their tests.
- **Momentum for mouse and touchpad, like touch:**
  - *Mouse drag pan:* on release, coast with the flick velocity, using the same `estimateVelocity` / `launchVelocity` / `PAN_FRICTION` as touch.
  - *Touchpad two-finger scroll pan:* when the wheel stream stops, the map coasts on at the stream's velocity and decelerates.
  - *Touchpad pinch zoom:* when the stream stops, zoom coasts (`zoomVelocity`, `ZOOM_FRICTION`), anchored at the cursor.
  - *Mouse wheel notch (pan or Ctrl-zoom):* a notch glides to its target over a short ease instead of jumping. That is how a stepped wheel gets momentum; Cosmos's `WHEEL_EASE_SECONDS` glide (`src/cosmos/inertia.ts`) is the model. Telling a notch from a touchpad needs a classifier; reuse Cosmos's `WheelClassifier` (`src/cosmos/wheel-input.ts`) rather than writing a second one.
  - Any new wheel event, pointerdown or programmatic move stops a coast, as `stopInertia` does today.
- **Desktop pan stays unbounded.** The touch rubber-band and pan bounds stay touch-only unless they are free to share. Say which in the report.

## Facts and risks
- The comment at `MindMapView.ts` ~L466–470 says momentum is touch-only because "trackpads already emit OS-level momentum wheel events". That holds on macOS but probably not on Sawyer's Linux machine. **Measure, don't assume:** add a temporary debug log (or a MindMapPerf row) of wheel `deltaX`/`deltaY`/`deltaMode`/timestamps, and ask Sawyer in the test queue whether events keep arriving after the fingers lift. Design so both cases work. If the OS sends its own momentum, the events taper off, the velocity at the gap is below `PAN_MIN_FLING_VELOCITY`, and no coast of ours starts, so the two don't compound. Remove the debug log before committing, or leave it behind a perf-readout flag.
- The end of a wheel stream is only visible as a gap. Choose the gap (~50–80 ms) so the coast doesn't start noticeably late. `STALE_SAMPLE_MS` (60) in `estimateVelocity` drops stale samples, so take the velocity as of the last event, not as of the gap.
- All motion must go through the existing `updateViewBox` / transform pan path (T87, T142). Coasting must not regress the 2D perf work. `handleWheel` is wrapped in `timedGesture`, so keep it that way and time the coast steps the way touch inertia steps are timed today.
- Docs: `docs/mind-mapping/navigation.md` input table (~L57 says scroll zooms). Update the Touchpad/mouse rows and the footnote. `docs/mind-mapping/cosmos.md` stays as it is.

## Context budget (~55k)
`MindMapView.ts` is 10,656 lines (~84k tokens). Read **only** these ranges:
- constants L135–140; fields L240–250 and L455–530 (pointer and inertia state); wheel registration L2035–2045
- `updateViewBox` L3434–3470
- pointer handlers `handlePointerDown` / `Move` / `Up` L3865–4300 (where mouse pan starts, and the touch flick launch to mirror)
- inertia: sample/launch/`startInertia`/`stopInertia`/`stepInertia` L4475–4600; `handleWheel` L4695–4725
- grep `-a` for anything else (NUL bytes make plain grep return nothing in this file)

Also: `src/mindmap-inertia.ts` (265, whole) + its test; `src/mindmap-viewport.ts` L215–245 + the `wheelLogZoom` tests; `src/cosmos/wheel-input.ts` (whole, 192) and `src/cosmos/inertia.ts` L60–110 (the wheel glide); `docs/mind-mapping/navigation.md`.

## Acceptance criteria
- In the Mindmap layout, two-finger touchpad scroll pans in any direction, diagonals included, and does not zoom.
- Ctrl + two-finger scroll and touchpad pinch zoom around the cursor.
- The mouse wheel pans vertically, Shift + wheel pans horizontally, and Ctrl + wheel zooms around the cursor.
- Releasing a mouse drag pan with speed coasts and decelerates. A slow release does not coast.
- Lifting fingers mid-swipe on the touchpad coasts the pan. Lifting mid-pinch coasts the zoom. Neither doubles up with OS momentum where the OS sends it.
- Mouse wheel notches glide, not jump, for both pan and zoom.
- Clicking, a new scroll or a touch stops any coast immediately. A click that stops a coast doesn't clear the selection (same rule as touch).
- Touch-screen behaviour is unchanged. Cosmos is unchanged.
- Pure logic (wheel → pan/zoom mapping, stream-end velocity, glide) is in `src/mindmap-viewport.ts` / `src/mindmap-inertia.ts` with unit tests. `npm run lint`, `npm test` and `npm run build` pass.

## Test plan
In any mind map (Perf 3k for the perf check):
1. Touchpad: swipe up, down, left, right and diagonally. The map follows the fingers, and a quick swipe keeps gliding after lift-off. Ctrl + swipe and pinch zoom around the pointer, and a quick pinch keeps zooming a little after lift-off.
2. Mouse: wheel scrolls the map up/down and glides per notch. Shift+wheel scrolls sideways. Ctrl+wheel zooms smoothly around the pointer. Drag the background and fling: it coasts. Drag slowly and stop: it stays put.
3. During any coast, click the background, scroll, or press a key that moves the map: the coast stops at once.
4. Phone/tablet: pan, fling and pinch behave as before.
5. Switch the note to Organic or Planets: scroll still zooms there.
6. Perf 3k: the perf readout during a coast is no worse than during a drag pan.
