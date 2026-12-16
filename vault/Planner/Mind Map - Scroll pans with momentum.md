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
status: Done
batch: 18
priority:
progress:
date_created: 2026-12-02T21:24:46.000Z
date_modified: 2026-12-02T21:57:58.000Z
date_start_scheduled: 2026-12-02T21:25:37.000Z
date_start_actual: 2026-12-02T21:25:37.000Z
date_end_scheduled: 2026-12-16T03:01:11Z
date_end_actual: 2026-12-16T03:01:11Z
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
pull_request: https://github.com/SawyerRensel/Osmosis/pull/56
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
  - ~~*Touchpad two-finger scroll pan:* when the wheel stream stops, the map coasts on at the stream's velocity and decelerates.~~ Dropped in test round 1: touchpad pan is 1:1, no coast.
  - ~~*Touchpad pinch zoom:* when the stream stops, zoom coasts (`zoomVelocity`, `ZOOM_FRICTION`), anchored at the cursor.~~ Dropped in test round 1: touchpad zoom is 1:1, no coast.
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
- ~~Lifting fingers mid-swipe on the touchpad coasts the pan. Lifting mid-pinch coasts the zoom. Neither doubles up with OS momentum where the OS sends it.~~ Replaced in test round 1: touchpad pan and zoom move 1:1 with the fingers and stop where they stop. They never coast or glide. OS momentum events, where sent, are followed as ordinary wheel events.
- Mouse wheel notches glide, not jump, for both pan and zoom.
- Clicking, a new scroll or a touch stops any coast immediately. A click that stops a coast doesn't clear the selection (same rule as touch).
- Touch-screen behaviour is unchanged. Cosmos is unchanged.
- Pure logic (wheel → pan/zoom mapping, stream-end velocity, glide) is in `src/mindmap-viewport.ts` / `src/mindmap-inertia.ts` with unit tests. `npm run lint`, `npm test` and `npm run build` pass.

## Test plan
In any mind map (Perf 3k for the perf check):
1. Touchpad: swipe up, down, left, right and diagonally. The map follows the fingers 1:1 and stops when they stop, held or lifted (test round 1). Ctrl + swipe and pinch zoom around the pointer, with no coast.
2. Mouse: wheel scrolls the map up/down and glides per notch. Shift+wheel scrolls sideways. Ctrl+wheel zooms smoothly around the pointer. Drag the background and fling: it coasts. Drag slowly and stop: it stays put.
3. During any coast, click the background, scroll, or press a key that moves the map: the coast stops at once.
4. Phone/tablet: pan, fling and pinch behave as before.
5. Switch the note to Organic or Planets: scroll still zooms there.
6. Perf 3k: the perf readout during a coast is no worse than during a drag pan.

## What was implemented

**Where it shipped:** [PR #56](https://github.com/SawyerRensel/Osmosis/pull/56) (batch 18) into `release/0.0.6`, from `batch/18-one-map-layouts`. Main commits 86bb6a4, fix round 1 4f6bc50. Manual test: failed round 1 (the touchpad coasted with fingers still down); Sawyer confirmed the fix at land.

The touchpad coast was dropped in round 1: touchpad pan and zoom are 1:1.

The cause, fix, decisions, surface map and fixtures are in *Implementation notes* below and the *Test round 1 fix* section.

## Implementation notes
Code commits on `batch/18-one-map-layouts`: `86bb6a4` (first build), `4f6bc50` (test round 1 fix: touchpad 1:1, no coast). The round 1 section below supersedes the first build's touchpad coast wherever the two disagree.

### Approach
- **Wheel → move** is one pure function, `wheelMove` (`src/mindmap-viewport.ts`). Ctrl or Cmd held (a pinch arrives as Ctrl + wheel) zooms at `PINCH_ZOOM_GAIN`. Anything else pans by `deltaX` and `deltaY` together, so diagonals have no axis lock. Shift with `deltaX === 0` swaps the axes. `wheelLogZoom`, `WHEEL_ZOOM_GAIN` and `MAX_WHEEL_DELTA_PX` had no other users, so they and their tests are gone. Cosmos has its own `wheelLogZoom` in `src/cosmos/depth.ts`, which is untouched.
- **Notch or stream** is decided by Cosmos's `WheelClassifier`, reused as it is.
  - A **`"wheel"`** event (a mouse notch, or Ctrl + notch) is added to a pending glide (`wheelGlide`: screen px of pan and ln of zoom). The existing inertia rAF loop eases that glide in with `wheelGlideStep`, which is Cosmos's `easeLook` with a 100 ms time constant. The glide always adds up to exactly the notch.
  - ~~A **`"touchpad"`** event moves the map at once and goes into a `WheelStream`, which coasts when a 70 ms gap ends it.~~ Removed in round 1: a touchpad event moves the map at once and nothing follows.
- **Mouse drag fling.** The mouse branch of `handlePointerMove` now records pan samples, and `handlePointerUp` calls `startPanInertia` for every pointer type. Touch takes the same path as before.
- **Stopping.** `stopInertia`, called on pointerdown and on every programmatic move (fit, centre, zoom step, restore, close), now also clears the glide (the stream and its timer were removed in round 1). A wheel event only zeroes the coast velocities, so it stops a coast but adds to a glide.
- **Click that stops a coast.** `handleClick` (mouse) now honours `stoppedInertiaOnDown`, the same rule as touch. A click while only a glide is running does not count as stopping a coast, so it still selects.
- Every motion goes through `updateViewBox` (the T87 layer-transform path). Coast and glide frames are timed as `gesture` inside `stepInertia`, as touch inertia frames already were. `handleWheel` stays wrapped in `timedGesture`.

### Decisions worth remembering
- **The pan bounds and rubber band stay touch-only. Sharing them is not free.** Desktop pan is unbounded, so a mouse or touchpad coast that starts outside the bounds would spring back. That would be a new behaviour, and it would fight the drag that put the map there. A `coastBounded` flag picks the bounds per coast: true for touch flings and pinches, false for a mouse fling (the only desktop coast since round 1).
- **A glide is not a coast.** A new notch adds to it (as in Cosmos), and a click during its sub-pixel tail is still a click. Counting it as a coast would swallow the click on a node made right after scrolling to it (a 100 px glide takes about 0.5 s to fall under 0.5 px).
- **One glide time constant (100 ms) for pan and zoom.** Cosmos uses 200 ms for zoom, which felt too floaty for a pan. `WHEEL_GLIDE_MS` is the knob if either feels off.
- **Ctrl + two-finger swipe zooms at the pinch gain** (unchanged since T123 treated every Ctrl + wheel as a pinch). Touchpad swipe deltas are larger than pinch deltas, so it zooms faster than a pinch.
- **The diagnostic stays in, behind the perf readout.** Its `wheel:` line shows the classifier's verdict, the pan or zoom kind, the event count and time span of the last gesture, the sizes of its last 8 events, and how many events glided (round 1; it used to show whether our coast started). It records nothing while the readout is hidden.

### Surface map
| File | Change |
|---|---|
| `src/mindmap-viewport.ts` | `wheelLogZoom`, `WHEEL_ZOOM_GAIN` and `MAX_WHEEL_DELTA_PX` replaced by `wheelMove` / `WheelDelta` / `WheelMove` |
| `src/mindmap-viewport.test.ts` | `wheelLogZoom` tests replaced by `wheelMove` tests: diagonal, Shift swap and no swap, Ctrl/Cmd zoom, line and page units |
| `src/mindmap-inertia.ts` | `WHEEL_GLIDE_MS`, glide epsilons, `wheelGlideStep` (`WheelStream` and `WHEEL_STREAM_GAP_MS` removed in round 1) |
| `src/mindmap-inertia.test.ts` | Glide adds up exactly, ~95% done in 3τ, frame-rate independent (stream tests removed in round 1) |
| `src/views/MindMapView.ts` | `handleWheel` rewritten, plus `endWheelStream` (removed in round 1), `zoomAbout` (shared by the pinch coast, the glide and the 1:1 wheel zoom), `stepWheelGlide`, `coastBounded`, mouse fling, wheel cleanup in `stopInertia`, click-stops-coast for mouse |
| `src/views/MindMapPerf.ts` | `wheelEvent` hook and the `wheel:` line (`wheelEnded` removed in round 1) |
| `docs/mind-mapping/navigation.md` | Viewport table: scroll pans, Shift sideways, Ctrl/Cmd zooms; momentum paragraph |

### Fixture
No new fixture. Use any mind map, such as `vault/tests/mindmap/large-map.md`, and `vault/tests/perf/Perf 3k.md` for the perf check.

### Not verified (no touchpad, mouse or GPU in the sandbox)
- Every feel and number above: glide length, and the drag fling's coast speed.
- ~~Whether Sawyer's Linux touchpad or Chromium sends momentum wheel events after lift-off.~~ Answered in round 1: it does not.
- Perf during a coast on Perf 3k.
- Lint, the full vitest suite (3776 tests) and the build all pass.

### Test round 1 fix (`4f6bc50`)
**Sawyer's result (FAIL):** "It shouldn't slingshot when I keep my fingers on the trackpad. Right now, when I two-finger pan or zoom, momentum occurs even when I'm only going for precise minor movements." Their `wheel:` readings on Linux:
- Small move, fingers held: `touchpad pan (mode 0) 6 events in 78 ms last sizes 1.9 3.9 15 13 13 15 coast at 0.79/ms`
- Small move, fingers held: `touchpad pan (mode 0) 1 events in 0 ms last sizes 4.8 (glide)`
- Fast swipe and lift: `touchpad pan (mode 0) 5 events in 56 ms last sizes 23 50 50 44 37 coast at 2.79/ms`

**Cause.**
- *Slingshot.* Linux and Obsidian send no OS momentum, and a wheel event carries no finger-lift signal. A stream whose fingers stay down and a stream whose fingers lift both stop dead at full size, so the stream-end coast fired on held fingers too.
- *Glide on a touchpad event.* `WheelClassifier` reports `"wheel"` for a gesture's first event until a second axis or a step finer than 2 px shows. The 4.8 px one-event move was single-axis with a step above 2 px, so it was read as a notch and glided in over ~300 ms. The same happens to the first event of most single-axis swipes.

**Settled with Sawyer: no synthetic touchpad momentum.** A touchpad two-finger pan and a pinch or Ctrl + swipe zoom move exactly 1:1 with the fingers and stop where the fingers stop. If an OS sends its own momentum (macOS, possibly native Wayland), it arrives as ordinary wheel events and the map follows it, with nothing added. The mouse drag fling and the mouse wheel notch glide stay.

**Fix.**
- `WheelStream`, `WHEEL_STREAM_GAP_MS`, the stream timer, `endWheelStream`, the wheel zoom coast and their tests are gone. `zoomAbout` stays: the pinch coast, the glide and the 1:1 wheel zoom all use it.
- `wheelGlides(e, source)` in `src/mindmap-viewport.ts` decides per event. An event glides only if the classifier says `"wheel"` **and** it is at least `WHEEL_NOTCH_MIN_PX` (20 px, with line and page deltas converted to px). Anything else moves the map at once.
- When an event the classifier calls `"touchpad"` arrives while a glide is still pending, `finishWheelGlide` applies the rest of the glide at once. That glide is a touchpad's first event, read as a notch before the classifier knew better. So a fast swipe whose first event is big lags its fingers by one event at most (about 14 ms in Sawyer's reading), then follows 1:1.
- The perf `wheel:` line groups events by the classifier's `GESTURE_GAP_MS` (200 ms) instead of the removed 70 ms gap. It ends with `all 1:1` or `N glided` instead of the coast verdict.
- `docs/mind-mapping/navigation.md` no longer promises touchpad momentum. It says a touchpad follows the fingers exactly, that OS momentum is followed where sent, and that drag flings and wheel notches keep theirs.

**Decisions worth remembering.**
- **A notch is told from a touchpad on the first event by size alone.** The first event cannot be told apart any other way: the classifier needs a second event, and a mouse notch's first event looks the same as a single-axis touchpad event. Size works because a notch is big (100 or 120 px, about 53 on Linux, 27 at Linux 200%) and a careful touchpad move starts small (Sawyer's 1.9 and 4.8). A small event moved at once is harmless on either device: macOS's 4 px wheel step and a high-resolution wheel's fractions are too small for a glide to matter.
- **20 px, not higher.** A notch that is wrongly moved at once (threshold too high) jumps, and nothing corrects it. A touchpad first event that is wrongly glided (threshold too low) is caught up on the very next event. So the cheaper error is a low threshold. Sawyer's fast swipe started at 23 px, so its first event glides for one event and then catches up. A unit test pins this down.
- **Only a `"touchpad"` verdict finishes a pending glide.** A small `"wheel"` event does not. Otherwise a macOS accelerated wheel (36 px, then 8 px) would cut its own notch glide short.
- **Unhandled corner.** A purely vertical touchpad stream whose deltas all share a step of at least 2 px, each 20 px or more, would still glide. Sawyer's Linux deltas are fractional, so the classifier settles on the second event. Revisit only if the readout shows `N glided` on a touchpad.

**Surface map (round 1).**
| File | Change |
|---|---|
| `src/mindmap-viewport.ts` | `WHEEL_NOTCH_MIN_PX`, `wheelGlides`, private `wheelUnitPx` (shared with `wheelMove`) |
| `src/mindmap-viewport.test.ts` | `wheelGlides`: notches glide at all common sizes and scales, line and page units, small events and touchpad events never glide, Sawyer's three readings through the real classifier |
| `src/mindmap-inertia.ts` / `.test.ts` | `WheelStream`, `WHEEL_STREAM_GAP_MS` and their tests removed |
| `src/views/MindMapView.ts` | `handleWheel` without the stream or timer, gated on `wheelGlides`. `finishWheelGlide` added. `endWheelStream` and the stream fields removed. Comments updated |
| `src/views/MindMapPerf.ts` | `wheelEnded` removed, `wheelEvent` counts glided events, `wheel:` line ends `all 1:1` / `N glided`, grouped by `GESTURE_GAP_MS` |
| `docs/mind-mapping/navigation.md` | Momentum paragraph: touchpad 1:1, OS momentum followed, drag fling and notch glide kept |

**Fixture.** None new. Any mind map, such as `vault/tests/mindmap/large-map.md`.

**Not verified (no touchpad or mouse in the sandbox).**
- Whether 20 px is under Sawyer's mouse notch. Read the `wheel:` line after one notch: it should end `1 glided`.
- Feel of the one-event catch-up at the start of a fast swipe.
- Lint (0 errors, 2 pre-existing sentence-case warnings), the full vitest suite (163 files, 3778 tests) and the build all pass.
