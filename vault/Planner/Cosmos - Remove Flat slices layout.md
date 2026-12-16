---
title: Cosmos - Remove Flat slices layout
summary: "T137. Delete the Cosmos Flat slices layout, its Flatten slider, code, tests and docs; a saved flat layout reads as Organic until T138 moves layout to the note."
tags:
  - task
calendar:
  - Optimization
context:
people:
location:
related:
  - "[[Map views - Layout per note replaces 2D-3D]]"
  - "[[3D Graph - Flatten branches]]"
status: Done
batch: 18
priority:
progress:
date_created: 2026-11-28T03:39:06.000Z
date_modified: 2026-11-28T03:39:06.000Z
date_start_scheduled: 2026-11-28T04:01:31.000Z
date_start_actual: 2026-11-28T04:01:31.000Z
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
# Cosmos - Remove Flat slices layout (T137)

## Why
The Mindmap layout (T138) takes Flat's place. The Cosmos layouts become Organic and Planets.

## Settled at intake (don't re-ask)
- Delete the flat-only code, the "Flatten branches" slider, the flatten tests and the Flat docs and glossary entries.
- **A saved `"flat"` layout reads as Organic** for now (`src/cosmos/overlays.ts` migration, around :126). T138 runs next and turns "no layout" into the vault's Default layout (Mindmap). Also change the overlays default (today `"flat"`, :83) to `"organic"`.
- **Keep** what Organic and Planets use: `notePush`, `flatCharges` (noteCores, the Note spacing charge, CosmosScene.ts:912-917), and `facingPhase` plus the ring phases (CosmosScene.ts:880; CosmosView.ts:11 imports `facingPhase`). Move any survivor out of `flatten.ts` into the module that uses it (or a small new one) before you delete `flatten.ts`. Check callers of `obbOverlap` and `ringDirections` before deleting them.
- The Planner note [[3D Graph - Flatten branches]] is history: leave it.

## Footprint (intake facts)
- `src/cosmos/flatten.ts` (694 lines) and `flatten.test.ts` (595 lines).
- `CosmosScene.ts`, ~30–40 lines: :51, :428-446, :680-683, :772, :906-907, :976, :1001, :1024, :1095.
- `src/cosmos/overlays.ts`: the `"flat"` mode, `flatten` (0.75), `effectiveFlatten` :151, and the migration :126.
- `src/cosmos/settings-sections.ts:38`, :57-58; `src/views/CosmosOverlays.ts` :26, :52, and the "Flatten branches" slider ~:139-150.
- Tests: `settle.test.ts` and `plating-bench.test.ts` import from flatten; about 11 test lines mention "flat".
- `e2e/measure-near-panels.ts` and `e2e/measure-graph3d-ticks.ts`: update them so they still compile (don't run them).
- Docs: `GLOSSARY.md:39-47` (Flat branch, Flat depth, Ring: drop Ring only if it is flat-only), plus `grep -rni "flat slices\|flatten" docs`.
- T132 left Flat-specific notes in `src/cosmos/branch-look.ts` (cross axis "world up in Organic and Flat"). Update the comments only.

## Context budget (~85k)
- `src/cosmos/flatten.ts`: read its exports and header, then only the bodies of what survives (`grep -n "^export" src/cosmos/flatten.ts`; `grep -rn "from \"./flatten\"\|cosmos/flatten" src e2e`).
- `src/views/CosmosScene.ts`: the line sites above ±15 lines, plus L870–920.
- `src/cosmos/overlays.ts` (whole, 379 lines); `src/cosmos/settings-sections.ts` (whole, 81 lines); `src/views/CosmosOverlays.ts` L1–160.
- The test files: only where they import or mention flat.

## Acceptance criteria
- No Flat layout in the UI, code or docs. `grep -rni "flatten\|\"flat\"" src` only finds the kept `flatCharges` / note-spacing names, or nothing.
- A vault saved with `layout: "flat"` opens Cosmos in Organic, with no error.
- Organic and Planets lay out exactly as before. The settle and plating tests pass unchanged, apart from removed flat cases.
- lint, test and build pass.

## Test plan
1. Open Cosmos on `vault/tests/graph3d/` notes. Settings → Layout & spacing offers Organic and Planets only, and there is no Flatten slider.
2. If the vault was on Flat, it now shows Organic.
3. Switch to Planets and back: both look as before.

## What was implemented

**Where it shipped:** [PR #56](https://github.com/SawyerRensel/Osmosis/pull/56) (batch 18) into `release/0.0.6`, from `batch/18-one-map-layouts`. Main commits 159bc7e. Manual test: Sawyer confirmed it at land.

The cause, fix, decisions, surface map and fixtures are in *Implementation notes* below.

## Implementation notes

Code commit: 159bc7e (`feat(T137)`), on `batch/18-one-map-layouts`.

### Approach
Deleted `src/cosmos/flatten.ts` and `flatten.test.ts` outright. In Organic there were never any flat branches (`flatDepth(0)` is Infinity, so `FlatLayouts.branches` returned `[]`), so every flat hook in `CosmosScene` was already a no-op outside the Flat layout: removing them leaves Organic and Planets doing exactly what they did. The two survivors moved to the modules that use them:
- `notePush`, `NoteBody`, `Body` → `src/cosmos/settle.ts` (next to `spaceCharges`, whose owed Note spacing push it applies). Its test moved to `settle.test.ts`.
- `facingPhase` → `src/cosmos/planets.ts` (Planets faces each note's first continent with it; `CosmosView` imports it from there). Its test moved to `planets.test.ts`, rewritten without `ringDirections`.

`overlays.ts`: `LayoutMode` is `"organic" | "planets"`, the default layout is `"organic"`, the `flatten` field and `effectiveFlatten` are gone. A saved `"flat"` (or anything unknown) falls through to the default, Organic, and the saved `flatten` value is dropped by `normalizeOverlays`.

### Decisions
- **`flatCharges` was removed, not kept.** The intake note listed it as a survivor, but it only moves strength from flat lines to their core; with no flat branches it returned an empty map and changed nothing. What Organic and Planets actually use, the Note spacing push (`spaceCharges` → `noteCores` → `notePush`), is kept intact. `noteCores` strength is now just `owed`.
- **`ringDirections` and `obbOverlap` removed**: no callers outside `flatten.ts` (checked). `ringPhases`/`capturePhases`/`faceNote` stay: Planets reads them through `world.update(..., phaseOf)`.
- **`flatSize` renamed `plateFootprint`** in `CosmosScene`: Planets was its only remaining user, and the old name and doc described flat slices.
- **Old-layout migration** `value.flatten === 0 ? "organic" : default` is gone: with Organic the default, every unknown or missing layout reads as Organic anyway.
- **`reshape` doc** now lists four deliberate re-settle exceptions (the flatten slider one is gone).
- **`e2e/measure-graph3d-ticks.ts`** rewritten to measure Organic (default) and Planets: the flat force, flat shape checks and flatten argument are gone; Organic keeps a plain clashing-plate count and farthest node. It bundles with esbuild; not run.
- **`own-plate.ts`** header still mentions "a flat branch" in its history paragraph ("This used to be solved by…"): it records why the old approach failed, so left as is.
- `overlays.layout` stays for T138, which moves layout into the note.

### Surface map
| File | Change |
|---|---|
| `src/cosmos/flatten.ts`, `flatten.test.ts` | Deleted |
| `src/cosmos/settle.ts` / `settle.test.ts` | Gained `notePush`, `NoteBody`, `Body` and the notePush test |
| `src/cosmos/planets.ts` / `planets.test.ts` | Gained `facingPhase` and its test |
| `src/cosmos/overlays.ts` / `overlays.test.ts` | No `"flat"` mode, no `flatten` field or `effectiveFlatten`; default `"organic"`; flat migration test |
| `src/cosmos/settings-sections.ts` / test | No `flatten` control |
| `src/views/CosmosOverlays.ts` | No Flat slices option, Flatten branches slider or `flattenLabel`; Layout description updated |
| `src/views/CosmosScene.ts` | No flat layouts, branches, places, flatten force, flat link scale or `reflatten`; `plateFootprint`; comments |
| `src/views/CosmosView.ts` | `facingPhase` import from `planets`; comment |
| `src/views/plating-bench.test.ts` | Flat layout bench removed |
| `src/cosmos/branch-look.ts`, `boundary3d.ts`, `appearance.ts` | Comments only |
| `e2e/measure-graph3d-ticks.ts`, `e2e/measure-near-panels.ts` | Flat removed (compiles; not run) |
| `GLOSSARY.md` | Flat branch, Flat depth, Ring removed (Ring was flat-only) |

### Fixture
Reuses `vault/tests/graph3d/` (no new fixture).

### Not verified
- Nothing in Obsidian: the Overlays menu, the flat → Organic migration on a real data.json, and Organic/Planets looking unchanged are for Sawyer's manual test.
- The e2e measurement scripts were compiled, not run.
