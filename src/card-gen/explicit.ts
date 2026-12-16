import { generateCardId, extractCardIds } from "../card-id";
import type { CardState, OcclusionSet } from "../database/types";
import {
	cardOcclusion,
	findFirstEmbed,
	findFirstEmbedWidth,
	findLabeledEmbeds,
	groupNumber,
	occlusionGroups,
	parseOccludeBlock,
	stripEmbedLabels,
} from "./occlusion";
import { CLOZE_COLOUR_PATTERN, colourAnswer, colourBlank, parseHighlightToken } from "./cloze-colour";
import type { GeneratedCard, FenceMetadata, DerivedSchedule } from "./types";

/** Match an osmosis code fence block (3+ backticks). */
const FENCE_REGEX = /^(`{3,})osmosis\s*$/;
const SEPARATOR = "***";
/** Obfuscator shown on card fronts in place of blanked content. */
export const CLOZE_BLANK = "░░░░░░░░";
/** Match inner code fence opening (```language). */
const INNER_FENCE_OPEN = /^```\w/;

/**
 * Prose cloze token match. Captures the three forms:
 *   ==text==        (group 1 = optional "cN:", group 2 = text)
 *   **text**        (group 3 = optional "cN:", group 4 = text)
 *   :::text:::      (group 5 = optional "cN:", group 6 = text)
 * The "cN:" prefix is optional on all three. When present it signals grouping.
 * A `==` cloze may also open with a colour emoji (`==🔴text==`); the emoji is
 * matched but not captured, so the group numbers above hold. See `cloze-colour.ts`.
 */
const PROSE_CLOZE_REGEX = new RegExp(
	`==${CLOZE_COLOUR_PATTERN}?(c\\d+:)?([^=]+)==|\\*\\*(c\\d+:)?([^*]+)\\*\\*|:::(c\\d+:)?(.+?):::`,
	"g",
);

/** Match an inline `:::...:::` token for stripping markers. */
const INLINE_MARKER_REGEX = /:::(?:c\d+:)?(.+?):::/g;

/** Check if a line closes a fence opened with the given backtick count. */
function isClosingFence(line: string, backtickCount: number): boolean {
	const trimmed = line.trim();
	const match = trimmed.match(/^(`{3,})\s*$/);
	return match !== null && match[1]!.length >= backtickCount;
}

/** Schedule field names, in the canonical spelling `applyScheduleField` switches on. */
const SCHEDULE_FIELDS = new Set([
	"stability", "difficulty", "due", "last-review",
	"reps", "lapses", "state", "learning-steps", "buried-until",
]);

/**
 * A derived card's schedule block key — `c1:`, `r:` — carrying no value and
 * opening an indented block of fields, the way frontmatter stores the same
 * data. The flat `c1-due:` spelling it replaced is still read.
 */
const DERIVED_SCHEDULE_KEY_REGEX = /^(r|c\d+)\s*:\s*$/;

/**
 * Canonical field name for a schedule key in either carrier's spelling, or null
 * when the key is not a schedule field.
 *
 * The fence header used to write `last-review`/`learning-steps` while
 * frontmatter wrote `lastReview`/`learningSteps`. The fence writes camelCase
 * now, so both have to read. Callers lowercase keys before they arrive here,
 * which is why the camelCase forms are matched flattened.
 */
function normalizeScheduleField(name: string): string | null {
	const key = name.trim().toLowerCase();
	if (key === "lastreview") return "last-review";
	if (key === "learningsteps") return "learning-steps";
	if (key === "burieduntil") return "buried-until";
	return SCHEDULE_FIELDS.has(key) ? key : null;
}

/** Valid card states for validation. */
const VALID_STATES = new Set<string>(["new", "learning", "review", "relearning"]);

function applyScheduleField(
	target: { stability?: number; difficulty?: number; due?: number; lastReview?: number; reps?: number; lapses?: number; state?: CardState; learningSteps?: number; buriedUntil?: number },
	field: string,
	value: string,
): void {
	switch (field) {
		case "stability":
			target.stability = parseFloat(value);
			break;
		case "difficulty":
			target.difficulty = parseFloat(value);
			break;
		case "due":
			target.due = new Date(value).getTime();
			break;
		case "last-review":
			target.lastReview = new Date(value).getTime();
			break;
		case "reps":
			target.reps = parseInt(value, 10);
			break;
		case "lapses":
			target.lapses = parseInt(value, 10);
			break;
		case "state":
			if (VALID_STATES.has(value)) {
				target.state = value as CardState;
			}
			break;
		case "learning-steps":
			target.learningSteps = parseInt(value, 10);
			break;
		case "buried-until": {
			const until = new Date(value).getTime();
			if (Number.isFinite(until)) target.buriedUntil = until;
			break;
		}
	}
}

/**
 * Parse a derived card's nested schedule block — a `c1:`/`r:` key plus its
 * indented fields — starting at `startIdx`. Returns null when `startIdx` is not
 * such a key.
 *
 * Mirrors `parseOccludeBlock`: the block runs to the first line that is blank,
 * unindented, or the closing fence.
 */
function parseDerivedScheduleBlock(
	lines: readonly string[],
	startIdx: number,
): { suffix: string; schedule: DerivedSchedule; nextIdx: number } | null {
	const keyMatch = lines[startIdx]?.trim().match(DERIVED_SCHEDULE_KEY_REGEX);
	if (!keyMatch) return null;

	let end = startIdx + 1;
	while (end < lines.length && /^\s+\S/.test(lines[end]!)) end++;

	const schedule: DerivedSchedule = {};
	for (const raw of lines.slice(startIdx + 1, end)) {
		const fieldMatch = raw.trim().match(/^(\w[\w-]*)\s*:\s*(.+)$/);
		if (!fieldMatch) continue;
		const field = normalizeScheduleField(fieldMatch[1]!);
		if (field) applyScheduleField(schedule, field, fieldMatch[2]!.trim());
	}

	return { suffix: keyMatch[1]!, schedule, nextIdx: end };
}

/**
 * Detect osmosis-cloze marker type on a line, and extract its optional group
 * number (-cN suffix). Returns null if the line has no marker.
 */
function detectCodeClozeMarker(
	line: string,
): { type: "single" | "start" | "end"; group: number | null } | null {
	// Match -start-cN, -end-cN, or -cN suffixes explicitly (longest first).
	const startMatch = line.match(/osmosis-cloze-start(?:-c(\d+))?\b/);
	if (startMatch) return { type: "start", group: startMatch[1] ? parseInt(startMatch[1], 10) : null };
	const endMatch = line.match(/osmosis-cloze-end(?:-c(\d+))?\b/);
	if (endMatch) return { type: "end", group: endMatch[1] ? parseInt(endMatch[1], 10) : null };
	const singleMatch = line.match(/osmosis-cloze(?:-c(\d+))?\b(?!-)/);
	if (singleMatch) return { type: "single", group: singleMatch[1] ? parseInt(singleMatch[1], 10) : null };
	return null;
}

/** Strip osmosis-cloze inline marker (and its comment prefix) from a line. */
function stripCodeClozeMarker(line: string): string {
	return line.replace(
		/\s*(?:#|\/\/|\/\*|<!--|--|%)\s*osmosis-cloze(?:-(?:start|end))?(?:-c\d+)?\s*(?:\*\/|-->)?\s*$/,
		"",
	);
}

/** Strip :::...::: inline cloze markers from a line, leaving just the text. */
function stripInlineClozeMarkers(line: string): string {
	return line.replace(INLINE_MARKER_REGEX, (_, text: string) => text);
}

/** Get the leading whitespace from a line. */
function getIndent(line: string): string {
	const match = line.match(/^(\s*)/);
	return match ? match[1]! : "";
}

/**
 * A single cloze occurrence. Describes one blanked span; multiple occurrences
 * that share a group number are blanked together on the same card.
 */
type ClozeOccurrence =
	| {
		kind: "prose";
		lineIdx: number;
		fullMatch: string; // the full ==..==, **..**, or :::..::: token
		text: string;      // the content without delimiters/group prefix
		delimiter: "==" | "**" | ":::";
	  }
	| {
		kind: "inline-code";
		lineIdx: number;
		fullMatch: string;
		text: string;
	  }
	| {
		kind: "code-single";
		lineIdx: number;
	  }
	| {
		kind: "code-multi";
		startIdx: number; // line index of the start marker (not blanked)
		endIdx: number;   // line index of the end marker (not blanked)
	  };

interface ClozeGroup {
	/** Card suffix number, e.g. 1 → "c1". */
	suffix: number;
	/** First source line the group appears on — used for source-order fallback. */
	firstLineIdx: number;
	occurrences: ClozeOccurrence[];
}

/** Find the inner code fence (```language ... ```) within content lines. */
function findInnerCodeFence(contentLines: string[]): { start: number; end: number } | null {
	let start = -1;
	for (let i = 0; i < contentLines.length; i++) {
		const trimmed = contentLines[i]!.trim();
		if (start === -1) {
			if (INNER_FENCE_OPEN.test(trimmed)) {
				start = i;
			}
		} else if (isClosingFence(contentLines[i]!, 3)) {
			return { start, end: i };
		}
	}
	return null;
}

/**
 * Collect every cloze occurrence in the fence content, grouped by user-authored
 * cN label. Anonymous occurrences each become their own group, numbered strictly
 * above the largest labeled group.
 *
 * `reserved` holds group numbers already claimed by the fence's shape sets.
 * Cloze groups and shape groups share one `cN` namespace per fence because both
 * derive `<fenceId>-cN`, so without this a caption cloze labelled `c1` beside an
 * occluded diagram whose masks are also `c1` would emit two cards under one ID
 * and the second would silently overwrite the first in the store.
 */
function collectClozeGroups(
	contentLines: string[],
	reserved: ReadonlySet<number> = new Set(),
): ClozeGroup[] {
	const innerFence = findInnerCodeFence(contentLines);
	const inCodeFence = (i: number): boolean =>
		innerFence !== null && i > innerFence.start && i < innerFence.end;

	// Map of labeled group number → occurrences (in source order).
	const labeled = new Map<number, ClozeOccurrence[]>();
	const anonymous: ClozeOccurrence[] = [];

	// Track lines already owned by a line-level code marker so inline markers on
	// those lines are ignored (existing precedence).
	const codeLineLevelLines = new Set<number>();

	// --- Pass 1: line-level code clozes (inside inner fence). --------------
	if (innerFence) {
		let multiStart = -1;
		let multiStartGroup: number | null = null;
		for (let i = innerFence.start + 1; i < innerFence.end; i++) {
			const marker = detectCodeClozeMarker(contentLines[i]!);
			if (!marker) continue;
			if (marker.type === "single") {
				codeLineLevelLines.add(i);
				const occ: ClozeOccurrence = { kind: "code-single", lineIdx: i };
				if (marker.group !== null) {
					if (!labeled.has(marker.group)) labeled.set(marker.group, []);
					labeled.get(marker.group)!.push(occ);
				} else {
					anonymous.push(occ);
				}
			} else if (marker.type === "start") {
				multiStart = i;
				multiStartGroup = marker.group;
			} else if (marker.type === "end" && multiStart !== -1) {
				for (let j = multiStart; j <= i; j++) codeLineLevelLines.add(j);
				const occ: ClozeOccurrence = {
					kind: "code-multi",
					startIdx: multiStart,
					endIdx: i,
				};
				// Prefer the start marker's group; fall back to the end marker's.
				const group = multiStartGroup ?? marker.group;
				if (group !== null) {
					if (!labeled.has(group)) labeled.set(group, []);
					labeled.get(group)!.push(occ);
				} else {
					anonymous.push(occ);
				}
				multiStart = -1;
				multiStartGroup = null;
			}
		}
	}

	// --- Pass 2: inline :::...::: inside the inner code fence. -------------
	if (innerFence) {
		for (let i = innerFence.start + 1; i < innerFence.end; i++) {
			if (codeLineLevelLines.has(i)) continue;
			const line = contentLines[i]!;
			for (const match of line.matchAll(/:::(c\d+:)?(.+?):::/g)) {
				const numStr = match[1]; // e.g., "c1:" or undefined
				const text = match[2]!;
				const fullMatch = match[0];
				const occ: ClozeOccurrence = {
					kind: "inline-code",
					lineIdx: i,
					fullMatch,
					text,
				};
				if (numStr !== undefined) {
					const num = parseInt(numStr.slice(1, -1), 10); // strip "c" and ":"
					if (!labeled.has(num)) labeled.set(num, []);
					labeled.get(num)!.push(occ);
				} else {
					anonymous.push(occ);
				}
			}
		}
	}

	// --- Pass 3: prose clozes (==/**/:::) outside the inner code fence. ----
	for (let i = 0; i < contentLines.length; i++) {
		if (inCodeFence(i)) continue;
		// Skip the fence delimiter lines themselves.
		if (innerFence && (i === innerFence.start || i === innerFence.end)) continue;

		const line = contentLines[i]!;
		for (const match of line.matchAll(PROSE_CLOZE_REGEX)) {
			const fullMatch = match[0];
			let delimiter: "==" | "**" | ":::";
			let labelPrefix: string | undefined;
			let text: string;
			if (match[2] !== undefined) {
				delimiter = "==";
				labelPrefix = match[1];
				text = parseHighlightToken(fullMatch).text;
			} else if (match[4] !== undefined) {
				delimiter = "**";
				labelPrefix = match[3];
				text = match[4]!;
			} else {
				delimiter = ":::";
				labelPrefix = match[5];
				text = match[6]!;
			}
			const occ: ClozeOccurrence = {
				kind: "prose",
				lineIdx: i,
				fullMatch,
				text,
				delimiter,
			};
			if (labelPrefix !== undefined) {
				const num = parseInt(labelPrefix.slice(1, -1), 10); // strip "c" and ":"
				if (!labeled.has(num)) labeled.set(num, []);
				labeled.get(num)!.push(occ);
			} else {
				anonymous.push(occ);
			}
		}
	}

	if (labeled.size === 0 && anonymous.length === 0) return [];

	// Compose final groups. Labeled groups keep their user-authored suffix
	// numbers verbatim. Anonymous groups are each their own group, numbered
	// strictly above the max labeled number, in source order.
	const firstLineOf = (occs: ClozeOccurrence[]): number => {
		let min = Number.POSITIVE_INFINITY;
		for (const o of occs) {
			const idx = o.kind === "code-multi" ? o.startIdx : o.lineIdx;
			if (idx < min) min = idx;
		}
		return min;
	};

	const groups: ClozeGroup[] = [];
	for (const [num, occs] of labeled) {
		// A shape set already owns this number — the occlusion card wins, since
		// its geometry cannot be re-labelled without reopening the editor.
		if (reserved.has(num)) continue;
		groups.push({ suffix: num, firstLineIdx: firstLineOf(occs), occurrences: occs });
	}

	let nextAnon = 1;
	for (const num of labeled.keys()) {
		if (num >= nextAnon) nextAnon = num + 1;
	}
	for (const num of reserved) {
		if (num >= nextAnon) nextAnon = num + 1;
	}
	// Anonymous groups are emitted in source order so the first anonymous
	// occurrence gets the lowest available number.
	const anonSorted = [...anonymous].sort((a, b) => {
		const ai = a.kind === "code-multi" ? a.startIdx : a.lineIdx;
		const bi = b.kind === "code-multi" ? b.startIdx : b.lineIdx;
		return ai - bi;
	});
	for (const occ of anonSorted) {
		const idx = occ.kind === "code-multi" ? occ.startIdx : occ.lineIdx;
		groups.push({ suffix: nextAnon++, firstLineIdx: idx, occurrences: [occ] });
	}

	groups.sort((a, b) => a.suffix - b.suffix);
	return groups;
}

/**
 * Render front/back for one cloze group. Every other group's markers are
 * stripped (prose: delimiters kept for `==` and `**`, removed for `:::`; code:
 * markers removed). Only the target group's occurrences are blanked.
 */
function renderClozeCard(
	contentLines: string[],
	groups: ClozeGroup[],
	targetIdx: number,
): { front: string; back: string } {
	const target = groups[targetIdx]!;

	// Lines fully owned by any code-multi region (marker + interior).
	// Marker lines never appear in output; interior lines are either blanked
	// (for the target region) or shown as-is (for other regions).
	const multiRegions: Array<{
		startIdx: number;
		endIdx: number;
		isTarget: boolean;
	}> = [];
	for (const group of groups) {
		for (const occ of group.occurrences) {
			if (occ.kind === "code-multi") {
				multiRegions.push({
					startIdx: occ.startIdx,
					endIdx: occ.endIdx,
					isTarget: group === target,
				});
			}
		}
	}

	// For code-single occurrences: map line index → (is target?).
	const codeSingleLines = new Map<number, boolean>();
	for (const group of groups) {
		for (const occ of group.occurrences) {
			if (occ.kind === "code-single") {
				codeSingleLines.set(occ.lineIdx, group === target);
			}
		}
	}

	// For inline-code + prose: collect targets vs. non-targets by line+fullMatch.
	// Non-targets always render their text (markers stripped); targets get the
	// blank obfuscator.
	const renderInlineLine = (i: number, raw: string): { front: string; back: string } => {
		const front = raw.replace(INLINE_MARKER_REGEX, (fullMatch, _text: string) => {
			const hit = target.occurrences.find(
				(o) => o.kind === "inline-code" && o.lineIdx === i && o.fullMatch === fullMatch,
			);
			return hit ? CLOZE_BLANK : fullMatch.replace(INLINE_MARKER_REGEX, (_, t: string) => t);
		});
		const back = raw.replace(INLINE_MARKER_REGEX, (_, text: string) => text);
		return { front, back };
	};

	const renderProseLine = (i: number, raw: string): { front: string; back: string } => {
		const replaceFront = (full: string): string => {
			const hit = target.occurrences.find(
				(o) => o.kind === "prose" && o.lineIdx === i && o.fullMatch === full,
			);
			if (hit) {
				// A coloured highlight blanks in its colour.
				return colourBlank(CLOZE_BLANK, full.startsWith("==") ? parseHighlightToken(full).colour : null);
			}
			// Non-target prose cloze: `:::` gets stripped to its text; `==`/`**`
			// stay wrapped so highlight/bold rendering is preserved on both sides.
			if (full.startsWith(":::")) {
				const inner = full.slice(3, -3);
				return inner.replace(/^c\d+:/, "");
			}
			// `==cN:text==` or `**cN:text**` → strip the `cN:` label; keep delimiters.
			// A coloured `==` becomes a coloured `<mark>`, without its emoji.
			if (full.startsWith("==")) return colourAnswer(full);
			const delim = "**";
			const body = full.slice(2, -2).replace(/^c\d+:/, "");
			return `${delim}${body}${delim}`;
		};
		const front = raw.replace(PROSE_CLOZE_REGEX, replaceFront);

		// Back: same as front but the target occurrence is NOT blanked — it's
		// shown like any other cloze would be on a non-target card.
		const replaceBack = (full: string): string => {
			if (full.startsWith(":::")) {
				const inner = full.slice(3, -3);
				return inner.replace(/^c\d+:/, "");
			}
			if (full.startsWith("==")) return colourAnswer(full);
			const body = full.slice(2, -2).replace(/^c\d+:/, "");
			return `**${body}**`;
		};
		const back = raw.replace(PROSE_CLOZE_REGEX, replaceBack);
		return { front, back };
	};

	const frontLines: string[] = [];
	const backLines: string[] = [];
	let targetMultiBlanked = false;
	const innerFence = findInnerCodeFence(contentLines);

	for (let i = 0; i < contentLines.length; i++) {
		// Skip code-multi marker lines outright (never shown).
		const asMarker = multiRegions.find((r) => r.startIdx === i || r.endIdx === i);
		if (asMarker) continue;

		// Interior of a code-multi region?
		const interior = multiRegions.find((r) => i > r.startIdx && i < r.endIdx);
		if (interior) {
			if (interior.isTarget) {
				if (!targetMultiBlanked) {
					const indent = getIndent(contentLines[i]!);
					frontLines.push(`${indent}${CLOZE_BLANK}`);
					targetMultiBlanked = true;
				}
				backLines.push(stripInlineClozeMarkers(contentLines[i]!));
			} else {
				const stripped = stripInlineClozeMarkers(contentLines[i]!);
				frontLines.push(stripped);
				backLines.push(stripped);
			}
			continue;
		}

		// Single-line code cloze?
		const singleIsTarget = codeSingleLines.get(i);
		if (singleIsTarget !== undefined) {
			const raw = contentLines[i]!;
			if (singleIsTarget) {
				const indent = getIndent(raw);
				frontLines.push(`${indent}${CLOZE_BLANK}`);
				backLines.push(stripInlineClozeMarkers(stripCodeClozeMarker(raw)));
			} else {
				const stripped = stripInlineClozeMarkers(stripCodeClozeMarker(raw));
				frontLines.push(stripped);
				backLines.push(stripped);
			}
			continue;
		}

		// Line may contain inline-code or prose clozes — route by location.
		const raw = contentLines[i]!;
		const inCode = innerFence !== null && i > innerFence.start && i < innerFence.end;
		if (inCode) {
			const { front, back } = renderInlineLine(i, raw);
			frontLines.push(front);
			backLines.push(back);
		} else {
			const { front, back } = renderProseLine(i, raw);
			frontLines.push(front);
			backLines.push(back);
		}
	}

	return { front: frontLines.join("\n"), back: backLines.join("\n") };
}

/**
 * A cloze fence's content with every deletion blanked (front) and filled in
 * (back), or null when it holds none. The Mind Map draws a fence whole like
 * this outside study. The same deletions count as in {@link renderClozeCard}:
 * inside an inner code fence only `:::…:::` is one, as `==` and `**` are code.
 */
export function wholeClozeSides(content: string): { front: string; back: string } | null {
	const lines = content.split("\n");
	const innerFence = findInnerCodeFence(lines);
	let found = false;
	const blank = (full: string): string => {
		found = true;
		return full.startsWith("==") ? colourBlank(CLOZE_BLANK, parseHighlightToken(full).colour) : CLOZE_BLANK;
	};
	const fill = (full: string): string => {
		if (full.startsWith("==")) return colourAnswer(full);
		if (full.startsWith(":::")) return full.slice(3, -3).replace(/^c\d+:/, "");
		return `**${full.slice(2, -2).replace(/^c\d+:/, "")}**`;
	};
	const front: string[] = [];
	const back: string[] = [];
	lines.forEach((line, i) => {
		const inCode = innerFence !== null && i > innerFence.start && i < innerFence.end;
		const regex = inCode ? INLINE_MARKER_REGEX : PROSE_CLOZE_REGEX;
		front.push(line.replace(regex, blank));
		back.push(line.replace(regex, fill));
	});
	return found ? { front: front.join("\n"), back: back.join("\n") } : null;
}

/**
 * Split a fence's header from its content, reading the two header facts
 * reading view needs: whether the card is excluded, and whether it declares
 * image occlusion.
 *
 * Pulled out of `parseFenceContent` so it can be tested without a plugin
 * instance. The indented blocks are the reason it is worth testing: an
 * `occlude[-label]:` or `c1:` key carries no value, so the single-line
 * `key: value` test rejects it and the scan would end *on top of* the block —
 * spilling a shape set, or a derived card's schedule, into the rendered content.
 */
export function splitFenceHeader(lines: readonly string[]): {
	contentStart: number;
	exclude: boolean;
	hasOcclusion: boolean;
} {
	let contentStart = 0;
	let exclude = false;
	let hasOcclusion = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!.trim();
		if (line === "") {
			contentStart = i + 1;
			break;
		}

		const occlude = parseOccludeBlock(lines, i);
		if (occlude) {
			hasOcclusion = true;
			contentStart = occlude.nextIdx;
			i = occlude.nextIdx - 1; // the loop's own i++ lands on nextIdx
			continue;
		}

		const derived = parseDerivedScheduleBlock(lines, i);
		if (derived) {
			contentStart = derived.nextIdx;
			i = derived.nextIdx - 1;
			continue;
		}

		if (/^\w[\w-]*\s*:\s*.+$/.test(line)) {
			const excludeMatch = line.match(/^exclude\s*:\s*(.+)$/i);
			if (excludeMatch) exclude = excludeMatch[1]!.trim() === "true";
			contentStart = i + 1;
			continue;
		}

		contentStart = i;
		break;
	}

	return { contentStart, exclude, hasOcclusion };
}

/** Shape sets to use instead of a fence's header ones: fence id → embed label → set. */
export type FenceOcclusionOverrides = ReadonlyMap<string, ReadonlyMap<string, OcclusionSet>>;

/**
 * Generate explicit cards from ```osmosis code fences.
 *
 * Fence format:
 * ```osmosis
 * id: a3f7b2c1
 * key: value     ← optional metadata lines (before first blank line)
 *
 * Front content
 * ***
 * Back content
 * ```
 *
 * Metadata keys: id, exclude, bidi, type-in, deck, hint
 * Schedule keys: stability, difficulty, due, lastReview, reps, lapses, state,
 *   learningSteps — the fence's own card, flat at the top level.
 * Derived cards (bidi reverse, cloze/occlusion groups) nest their schedule
 *   under a `r:`/`c1:` block. The pre-migration flat spelling (`r-due`,
 *   `c1-stability`, `c1-last-review`) still reads.
 * bidi: true generates two cards (forward + reverse as explicit_bidi type).
 *
 * If no *** separator, the fence is treated as a cloze card. Any of these
 * cloze forms are recognized, prose and code side-by-side in the same fence:
 *   - Prose:   ==text==, **text**, :::text::: (optional cN: prefix)
 *   - Inline code: :::text::: (optional cN: prefix) inside an inner ``` fence
 *   - Line code:   # osmosis-cloze (optional -cN suffix)
 *   - Region code: # osmosis-cloze-start / -end (optional -cN suffix)
 * Occurrences sharing a cN label are blanked together as one card.
 *
 * `fenceOcclusions` replaces the shape sets of the fences it names (by fence
 * `id:`, then embed label) — a sidecar-mode fence keeps its shapes in its
 * sidecar entry, and the entry owns the fence, so its header's `occlude-*`
 * blocks are ignored even when the replacement is empty. Passed in rather than
 * read here so generation stays a pure function of its arguments.
 */
export function generateExplicitCards(
	markdown: string,
	fenceOcclusions?: FenceOcclusionOverrides,
): GeneratedCard[] {
	const lines = markdown.split("\n");
	const cards: GeneratedCard[] = [];

	// Extract existing HTML comment IDs for backward compatibility
	const existingIds = extractCardIds(markdown);
	const idsByLine = new Map<number, string>();
	for (const ext of existingIds) {
		idsByLine.set(ext.line, ext.id);
	}

	let i = 0;
	while (i < lines.length) {
		const fenceMatch = lines[i]!.replace(/\s*<!--.*?-->/g, "").trim().match(FENCE_REGEX);
		if (!fenceMatch) {
			i++;
			continue;
		}

		const fenceStartLine = i;
		const backtickCount = fenceMatch[1]!.length;
		i++; // move past opening fence

		// Parse metadata lines (key: value before blank line)
		const metadata: FenceMetadata = {
			id: "",
			exclude: false,
			bidi: false,
			typeIn: false,
			deck: "",
			hint: "",
		};

		// Kept apart so the merge below is decided by format rather than by which
		// spelling happened to appear first in the header.
		const flatDerived = new Map<string, DerivedSchedule>();
		const nestedDerived = new Map<string, DerivedSchedule>();

		let metadataEnded = false;
		while (i < lines.length && !isClosingFence(lines[i]!, backtickCount)) {
			const line = lines[i]!.trim();

			if (!metadataEnded) {
				if (line === "") {
					metadataEnded = true;
					i++;
					continue;
				}

				// An `occlude[-label]:` key opens an indented block rather than
				// carrying a value, so it has to be consumed before the
				// single-line `key: value` match below rejects it and ends
				// metadata parsing early.
				const occlude = parseOccludeBlock(lines, i);
				if (occlude) {
					if (!metadata.occlusions) metadata.occlusions = new Map();
					metadata.occlusions.set(occlude.label, occlude.set);
					i = occlude.nextIdx;
					continue;
				}

				// A derived card's schedule is a nested block since the format
				// change. Like `occlude:`, the key carries no value, so it has to
				// be consumed before the `key: value` match below rejects it.
				const derivedBlock = parseDerivedScheduleBlock(lines, i);
				if (derivedBlock) {
					nestedDerived.set(derivedBlock.suffix, {
						...nestedDerived.get(derivedBlock.suffix),
						...derivedBlock.schedule,
					});
					i = derivedBlock.nextIdx;
					continue;
				}

				const metaMatch = line.match(/^(\w[\w-]*)\s*:\s*(.+)$/);
				if (metaMatch) {
					const key = metaMatch[1]!.toLowerCase();
					const value = metaMatch[2]!.trim();

					// Pre-migration derived schedule keys (e.g., r-due, c1-stability)
					const prefixMatch = key.match(/^(r|c\d+)-(.+)$/);
					const prefixField = prefixMatch ? normalizeScheduleField(prefixMatch[2]!) : null;
					if (prefixMatch && prefixField) {
						const suffix = prefixMatch[1]!;
						let derived = flatDerived.get(suffix);
						if (!derived) {
							derived = {};
							flatDerived.set(suffix, derived);
						}
						applyScheduleField(derived, prefixField, value);
						i++;
						continue;
					}

					const field = normalizeScheduleField(key);
					if (field) {
						applyScheduleField(metadata, field, value);
						i++;
						continue;
					}

					let recognized = true;
					switch (key) {
						case "id":
							metadata.id = value;
							break;
						case "exclude":
							metadata.exclude = value === "true";
							break;
						case "bidi":
							metadata.bidi = value === "true";
							break;
						case "type-in":
							metadata.typeIn = value === "true";
							break;
						case "deck":
							metadata.deck = value;
							break;
						case "hint":
							metadata.hint = value;
							break;
						default:
							recognized = false;
					}
					if (recognized) {
						i++;
						continue;
					}
				}
				metadataEnded = true;
			}

			break;
		}

		// Migration happens on write, one card at a time, so a three-group fence
		// sits with `c1:` nested and `c2-due:`/`c3-due:` still flat until those
		// two come up for review. Both forms have to survive that, and a group
		// described by both resolves field by field with the nested block
		// winning — it is what the most recent write produced.
		if (flatDerived.size > 0 || nestedDerived.size > 0) {
			const merged = new Map<string, DerivedSchedule>();
			for (const suffix of new Set([...flatDerived.keys(), ...nestedDerived.keys()])) {
				merged.set(suffix, { ...flatDerived.get(suffix), ...nestedDerived.get(suffix) });
			}
			metadata.derivedSchedules = merged;
		}

		// Collect content lines until closing fence
		const contentLines: string[] = [];
		while (i < lines.length && !isClosingFence(lines[i]!, backtickCount)) {
			contentLines.push(lines[i]!);
			i++;
		}

		if (i < lines.length) i++; // skip closing fence

		// An excluded fence still generates its cards — carrying `disabled`, the
		// same flag a suspended line card carries — rather than being skipped.
		//
		// Skipping made a suspended fence card vanish from the store, and with it
		// from the card browser, so nothing could unsuspend it. Every store query
		// that decides study and deck counts already skips disabled cards, so
		// emitting one is behaviour-preserving; and reading view never consulted
		// the store for this — NoteStudyProcessor reads `exclude` straight
		// out of the fence text.
		const suspension = metadata.exclude ? { disabled: true } : {};

		const fenceId = metadata.id
			|| idsByLine.get(fenceStartLine)
			|| generateCardId();

		const overridden = fenceOcclusions?.get(fenceId);
		if (overridden && overridden.size > 0) metadata.occlusions = new Map(overridden);
		else if (overridden) delete metadata.occlusions;

		const separatorIdx = contentLines.findIndex(
			(l) => l.trim() === SEPARATOR,
		);

		if (separatorIdx === -1) {
			// Cloze path — unified across prose and code — plus occlusion, which
			// is the same model with its geometry lifted into the header.
			const content = contentLines.join("\n").trim();
			if (content.length === 0) continue;

			const occlusionCards = buildOcclusionCards(
				contentLines,
				metadata,
				fenceId,
				fenceStartLine,
				suspension,
			);
			cards.push(...occlusionCards);

			const reserved = new Set(
				occlusionCards.map((card) => groupNumber(card.occlusion!.target)),
			);
			const groups = collectClozeGroups(contentLines, reserved);
			if (groups.length === 0) continue;

			const hasInlineCode = groups.some((g) =>
				g.occurrences.some((o) => o.kind === "inline-code"),
			);
			const hasCodeLevel = groups.some((g) =>
				g.occurrences.some((o) => o.kind === "code-single" || o.kind === "code-multi"),
			);
			const cardType = hasInlineCode || hasCodeLevel ? "code_cloze" : "explicit_cloze";

			for (let gi = 0; gi < groups.length; gi++) {
				const { front, back } = renderClozeCard(contentLines, groups, gi);
				const suffix = `c${groups[gi]!.suffix}`;
				const derivedSched = metadata.derivedSchedules?.get(suffix);
				cards.push({
					id: `${fenceId}-${suffix}`,
					card_type: cardType,
					front: metadata.hint
						? `${front}\n\n_Hint: ${metadata.hint}_`
						: front,
					back,
					deck: metadata.deck,
					sourceLine: fenceStartLine,
					typeIn: metadata.typeIn,
					...suspension,
					...spreadSchedule(derivedSched),
				});
			}
			continue;
		}

		const frontContent = contentLines.slice(0, separatorIdx).join("\n").trim();
		const backContent = contentLines
			.slice(separatorIdx + 1)
			.join("\n")
			.trim();

		if (frontContent.length === 0 && backContent.length === 0) continue;

		const front = metadata.hint
			? `${frontContent}\n\n_Hint: ${metadata.hint}_`
			: frontContent;

		if (metadata.bidi) {
			cards.push({
				id: fenceId,
				card_type: "explicit_bidi",
				front,
				back: backContent,
				deck: metadata.deck,
				sourceLine: fenceStartLine,
				typeIn: metadata.typeIn,
				...suspension,
				...spreadSchedule(metadata),
			});

			const reverseFront = metadata.hint
				? `${backContent}\n\n_Hint: ${metadata.hint}_`
				: backContent;
			const reverseSched = metadata.derivedSchedules?.get("r");
			cards.push({
				id: `${fenceId}-r`,
				card_type: "explicit_bidi",
				front: reverseFront,
				back: frontContent,
				deck: metadata.deck,
				sourceLine: fenceStartLine,
				typeIn: metadata.typeIn,
				...suspension,
				...spreadSchedule(reverseSched),
			});
		} else {
			cards.push({
				id: fenceId,
				card_type: "explicit",
				front,
				back: backContent,
				deck: metadata.deck,
				sourceLine: fenceStartLine,
				typeIn: metadata.typeIn,
				...suspension,
				...spreadSchedule(metadata),
			});
		}
	}

	// Belt and braces on the `{label}` markers. `bindEmbeds` already strips
	// them from occlusion cards, but a fence can mix an occluded diagram with a
	// caption cloze, and the label would ride through the cloze renderer into
	// every study surface as literal stray text beside the image. Stripping at
	// the one point every card leaves this generator means no future card path
	// can forget. Only the rendered output is cleaned — the source keeps its
	// labels, which is what binds the shapes to the embed.
	for (const card of cards) {
		card.front = stripEmbedLabels(card.front);
		card.back = stripEmbedLabels(card.back);
	}

	return cards;
}

/**
 * One card per shape group, for every embed the fence binds a shape set to.
 *
 * Content is narrowed to the card's own diagram — a fence may carry several
 * labelled embeds, and a card asking about one of them must not display the
 * rest. The card keeps *all* of its set's shapes, though, not just the target
 * group's: hide-all-guess-one paints every mask on the front, so the renderer
 * needs the siblings even while asking about one.
 */
function buildOcclusionCards(
	contentLines: string[],
	metadata: FenceMetadata,
	fenceId: string,
	fenceStartLine: number,
	suspension: { disabled?: boolean },
): GeneratedCard[] {
	const occlusions = metadata.occlusions;
	if (!occlusions || occlusions.size === 0) return [];

	const content = contentLines.join("\n");
	const cards: GeneratedCard[] = [];

	for (const { label, target, width, body } of bindEmbeds(content, occlusions)) {
		const set = occlusions.get(label)!;
		for (const group of occlusionGroups(set)) {
			const derived = metadata.derivedSchedules?.get(group);
			cards.push({
				id: `${fenceId}-${group}`,
				card_type: "occlusion",
				front: metadata.hint ? `${body}\n\n_Hint: ${metadata.hint}_` : body,
				back: body,
				deck: metadata.deck,
				sourceLine: fenceStartLine,
				typeIn: metadata.typeIn,
				occlusion: cardOcclusion(target, set, group, width),
				...suspension,
				...spreadSchedule(derived),
			});
		}
	}

	return cards;
}

/**
 * Pair each declared shape set with the embed it belongs to, and the content
 * that embed's cards should show.
 *
 * **Every card gets the fence's whole body**, other diagrams included. A card
 * asking about one diagram used to have the others cut out of it, on the
 * grounds that they were not what was being asked; in practice a fence holds
 * several diagrams precisely because they explain each other, and hiding the
 * elevation while asking about the cross-section threw away the context the
 * author was providing. The sibling diagrams render unmasked — they are not
 * being asked, and covering parts of them would pose a second question this
 * card never answers.
 *
 * A label may only bind once: two embeds carrying `{a}` would otherwise derive
 * the same `<fenceId>-cN` IDs twice and the later card would overwrite the
 * earlier one in the store.
 */
function bindEmbeds(
	content: string,
	occlusions: ReadonlyMap<string, OcclusionSet>,
): Array<{ label: string; target: string; width?: number; body: string }> {
	// Bare `occlude:` — the line-card spelling, also accepted in a fence that
	// holds a single embed, so the two carriers stay legible the same way.
	const bare = occlusions.get("");
	if (bare && occlusions.size === 1) {
		const target = findFirstEmbed(content);
		return target === null
			? []
			: [{ label: "", target, width: findFirstEmbedWidth(content), body: stripEmbedLabels(content) }];
	}

	const bound: Array<{ label: string; target: string; width?: number; body: string }> = [];
	const used = new Set<string>();
	for (const embed of findLabeledEmbeds(content)) {
		const set = occlusions.get(embed.label);
		if (!set || set.shapes.length === 0 || used.has(embed.label)) continue;
		used.add(embed.label);
		bound.push({
			label: embed.label,
			target: embed.target,
			width: embed.width,
			body: stripEmbedLabels(content),
		});
	}
	return bound;
}

/**
 * Extract schedule fields from a metadata or derived schedule object,
 * returning only the fields that are defined.
 */
function spreadSchedule(
	source?: DerivedSchedule | FenceMetadata,
): Partial<Pick<GeneratedCard, "stability" | "difficulty" | "due" | "lastReview" | "reps" | "lapses" | "state" | "learningSteps" | "buriedUntil">> {
	if (!source) return {};
	const result: Record<string, unknown> = {};
	if (source.stability !== undefined) result.stability = source.stability;
	if (source.difficulty !== undefined) result.difficulty = source.difficulty;
	if (source.due !== undefined) result.due = source.due;
	if (source.lastReview !== undefined) result.lastReview = source.lastReview;
	if (source.reps !== undefined) result.reps = source.reps;
	if (source.lapses !== undefined) result.lapses = source.lapses;
	if (source.state !== undefined) result.state = source.state;
	if (source.learningSteps !== undefined) result.learningSteps = source.learningSteps;
	if (source.buriedUntil !== undefined) result.buriedUntil = source.buriedUntil;
	return result;
}
