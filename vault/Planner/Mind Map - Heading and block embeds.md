---
title: Mind Map - Heading and block embeds
summary: "T144. `![[Note#Heading]]` and `![[Note#^id]]` embed only that section or block in the Mindmap layout, instead of the whole note."
tags:
  - task
calendar:
  - Bug
context:
people:
location:
related:
  - "[[Mind Map - 60 fps on Perf 3k]]"
status: In-Review
batch: 18
priority:
progress:
date_created: 2026-12-15T21:07:00
date_modified: 2026-12-15T21:07:00
date_start_scheduled: 2026-12-15T21:07:00
date_start_actual: 2026-12-15T21:07:00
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
pull_request: https://github.com/SawyerRensel/Osmosis/pull/56
---

# Mind Map - Heading and block embeds (T144)

## Report
Sawyer, 2026-12-15: `Javascript.md` took a minute or two to open in the Mindmap layout after adding heading embeds. The map showed each embedded note whole. Cosmos already embeds only the section.

## Cause
- `embedTargetPath` (`src/transclusion.ts`) dropped the `#fragment`, so every snippet embed cloned, rendered and measured its whole source note, with that note's own embeds. In `Trace-20261215T205533.json` the map layer is up to 439,135 px tall at 0.318 zoom.
- Read from code, not measured: `planOpening` (`MindMapView.ts`, T84) returns null when the note has `styles` or `variants`, so such a note measures every node before drawing anything.

## Change (commit c7aa53e)
- The resolver expands only the heading's section or the block. Headings match as Obsidian matches links (`headingMatches`), and a heading path (`#A#B`) is followed.
- A heading or block that doesn't exist leaves the embed as one unresolved node.
- Cycles are found by embed site, not by file, so one section of a note may embed another.
- The resolver has its own parse cache. It shared the map's, whose trees `expandTree` changes in place. Embedding a note already opened as a map could label its nested embeds' nodes with the wrong `sourceFile`, so an edit would go to the wrong file. A throwaway test reproduced the wrong label.

Sawyer's test, round 1 (2026-12-15): loads in about 1.5 s, embeds show only their section, edits land correctly. One failure, below.

### Flashcard goes blank after an edit
After editing an embedded heading, an `osmosis` fence in that embed redrew as an empty box. Not specific to embeds. From the code (the fence's own text wasn't seen):
- The map didn't recognise the fence as a card, so it drew it as a code block. Its cloze parser knew `==x==` and `**x**` but not `:::x:::`. An unfinished card takes the same path.
- Our fence processor fills its element a frame after the render resolves. `cacheNodeHtml` had already copied the empty element, and every later redraw cloned that copy.

Fix: the map reads clozes by the generator's rules (`wholeClozeSides` in `explicit.ts`), and `cacheNodeHtml` never keeps a block a processor drew. 
Round 2 (2026-12-15): no longer blank, but the front and back drew over each other. T89's one-cell grid for code-block nodes (`styles.css`, for the language label) also applied to flashcards, which are code-block nodes, so this hit every two-sided card on the map, not only embeds. Cards now carry `osmosis-node-flashcard` and keep the normal column layout. A static render in headless Chromium with the real `styles.css` reproduced the overlap and showed the fix. Sawyer confirmed the fix in Obsidian the same day.

Still open: the note's styles make it skip the T84 progressive open (see Cause); at ~1.5 s that isn't pressing.

Not done: same-note embeds (`![[#Heading]]`) are still unresolved, as before.
