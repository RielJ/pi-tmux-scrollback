/**
 * The parts of pi's fullscreen TUI that copy mode drives: the transcript scroll view, the text
 * selection, transcript search and the clipboard. Pi already implements all of them for the mouse
 * and ctrl+f; copy mode moves them with the keyboard instead of keeping its own copy of the text.
 *
 * Most of these members are private in pi-tui, so this file is the boundary: `piScreen` checks
 * every member it uses at runtime and returns undefined when a pi update renames or reshapes one.
 * The caller then falls back to replaying the transcript into tmux. Nothing past this file sees
 * pi's internals.
 */
import { stripTerminalSequences, type TUI, visibleWidth } from "@earendil-works/pi-tui";

import type { CopyDoc, Direction, Point, Range } from "./copy-mode.ts";

/** A snapshot of the transcript taken for one key press. */
export interface Snapshot extends CopyDoc {
	readonly lines: readonly string[];
}

export interface SearchHit {
	at: Point;
	index: number;
	total: number;
}

export interface PiScreen {
	snapshot(): Snapshot;
	/** True while the view sticks to new output (scrolled to the bottom). */
	isFollowing(): boolean;
	/** Scroll so `row` is visible: the least needed, or a third down like pi's own search. Stops following. */
	reveal(row: number, how: "nearest" | "center"): void;
	highlight(range: Range | undefined): void;
	/** Search with pi's transcript search and make the match after (or before) `from` current. */
	search(query: string, from: Point, direction: Direction): SearchHit | undefined;
	closeSearch(): void;
	/** The selected text, exactly as pi copies it. */
	selectedText(): string | undefined;
	/** Copy with pi's clipboard path (native clipboard, else OSC 52); pi flashes "Copied!". */
	copyText(text: string): Promise<boolean>;
	scrollToEnd(): void;
	render(): void;
}

/** pi-tui's ScrollView. It is public, but pi hands it out only through a private method. */
interface ScrollView {
	readonly scrollTop: number;
	readonly viewportHeight: number;
	readonly isFollowingEnd: boolean;
	scrollTo(row: number): void;
	scrollToEnd(): void;
	render(width: number): string[];
	contentWidth(columns: number): number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function asScrollView(value: unknown): ScrollView | undefined {
	if (!isRecord(value)) return undefined;
	const { scrollTo, scrollToEnd, render, getContentWidth } = value;
	if (typeof scrollTo !== "function" || typeof scrollToEnd !== "function") return undefined;
	if (typeof render !== "function" || typeof getContentWidth !== "function") return undefined;
	if (typeof value.scrollTop !== "number" || typeof value.viewportHeight !== "number") return undefined;
	return {
		// Getters, so reads stay live after scrolling.
		get scrollTop() {
			return Number(value.scrollTop);
		},
		get viewportHeight() {
			return Number(value.viewportHeight);
		},
		get isFollowingEnd() {
			return value.isFollowingEnd === true;
		},
		scrollTo: (row) => scrollTo.call(value, row, { disableFollow: true }),
		scrollToEnd: () => scrollToEnd.call(value),
		render(width) {
			const lines: unknown = render.call(value, width);
			return Array.isArray(lines) ? lines.filter((line) => typeof line === "string") : [];
		},
		contentWidth: (columns) => Number(getContentWidth.call(value, columns)),
	};
}

/** pi's open search: the match list plus the fields copy mode sets to pick the current match. */
interface OpenSearch {
	state: Record<string, unknown>;
	matches: readonly (Point | undefined)[];
	showQuery(query: string): void;
	showResult(index: number, total: number): void;
	unfocus(): void;
}

function matchStart(match: unknown): Point | undefined {
	if (!isRecord(match) || !Array.isArray(match.segments)) return undefined;
	const first: unknown = match.segments[0];
	if (!isRecord(first) || typeof first.row !== "number" || typeof first.startCol !== "number") return undefined;
	return { row: first.row, col: first.startCol };
}

function asOpenSearch(value: unknown): OpenSearch | undefined {
	if (!isRecord(value) || !Array.isArray(value.matches)) return undefined;
	const { component, overlay } = value;
	const call = (target: unknown, name: string, ...args: unknown[]): void => {
		if (!isRecord(target)) return;
		const fn = target[name];
		if (typeof fn === "function") fn.apply(target, args);
	};
	return {
		state: value,
		matches: value.matches.map(matchStart),
		showQuery: (query) => call(isRecord(component) ? component.input : undefined, "setValue", query),
		showResult: (index, total) => call(component, "setResult", index, total),
		unfocus: () => call(overlay, "unfocus"),
	};
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Terminal cells of one rendered line: wide graphemes take two entries, the second "". */
export function toCells(line: string): string[] {
	const cells: string[] = [];
	for (const { segment } of graphemes.segment(stripTerminalSequences(line))) {
		const width = visibleWidth(segment);
		if (width === 0) {
			if (cells.length > 0) cells[cells.length - 1] += segment;
			continue;
		}
		cells.push(segment);
		for (let i = 1; i < width; i++) cells.push("");
	}
	return cells;
}

/** First match after `from` going forward, or last before it going backward; wraps like tmux. */
export function pickMatch(matches: readonly (Point | undefined)[], from: Point, direction: Direction): number {
	if (matches.length === 0) return -1;
	const after = (p: Point | undefined) => p !== undefined && (p.row > from.row || (p.row === from.row && p.col > from.col));
	const before = (p: Point | undefined) => p !== undefined && (p.row < from.row || (p.row === from.row && p.col < from.col));
	if (direction === "forward") {
		const index = matches.findIndex(after);
		return index < 0 ? 0 : index;
	}
	const index = matches.findLastIndex(before);
	return index < 0 ? matches.length - 1 : index;
}

/** The copy-mode surface of a fullscreen pi TUI, or undefined in regular mode or after a pi change. */
export function piScreen(tui: TUI): PiScreen | undefined {
	if (tui.mode !== "fullscreen") return undefined;
	if (!("getPrimaryScrollView" in tui) || typeof tui.getPrimaryScrollView !== "function") return undefined;
	if (!("toggleSearch" in tui) || typeof tui.toggleSearch !== "function") return undefined;
	if (!("closeSearch" in tui) || typeof tui.closeSearch !== "function") return undefined;
	if (!("updateSearchQuery" in tui) || typeof tui.updateSearchQuery !== "function") return undefined;
	if (!("getActiveSelectionText" in tui) || typeof tui.getActiveSelectionText !== "function") return undefined;
	if (!("copyTextToClipboard" in tui) || typeof tui.copyTextToClipboard !== "function") return undefined;
	if (!("selectionAnchor" in tui) || !("selectionFocus" in tui) || !("activeSearch" in tui)) return undefined;
	const { getPrimaryScrollView, toggleSearch, closeSearch, updateSearchQuery, getActiveSelectionText } = tui;
	const copyTextToClipboard = tui.copyTextToClipboard;
	if (!asScrollView(getPrimaryScrollView.call(tui))) return undefined;

	const view = (): ScrollView => {
		const current = asScrollView(getPrimaryScrollView.call(tui));
		if (!current) throw new Error("pi's transcript view changed shape");
		return current;
	};

	return {
		snapshot() {
			const v = view();
			const lines = v.render(v.contentWidth(tui.terminal.columns));
			const cache = new Map<number, string[]>();
			return {
				lines,
				lineCount: lines.length,
				viewportTop: v.scrollTop,
				viewportHeight: v.viewportHeight,
				cells(row) {
					let cells = cache.get(row);
					if (!cells) {
						cells = toCells(lines[row] ?? "");
						cache.set(row, cells);
					}
					return cells;
				},
			};
		},
		isFollowing: () => view().isFollowingEnd,
		reveal(row, how) {
			const v = view();
			const top = v.scrollTop;
			const height = Math.max(1, v.viewportHeight);
			if (row >= top && row < top + height) {
				// Already visible: stay put, but stop following so new output doesn't move the view.
				if (v.isFollowingEnd) v.scrollTo(top);
				return;
			}
			if (how === "center") v.scrollTo(Math.max(0, row - Math.floor(height / 3)));
			else if (row < top) v.scrollTo(row);
			else v.scrollTo(row - height + 1);
		},
		highlight(range) {
			// pi checks that a selection belongs to the view it is painting.
			const scrollView: unknown = getPrimaryScrollView.call(tui);
			tui.selectionAnchor = range && { ...range.start, scrollView };
			tui.selectionFocus = range && { ...range.end, scrollView, boundary: true };
			tui.requestRender();
		},
		search(query, from, direction) {
			if (!asOpenSearch(tui.activeSearch)) toggleSearch.call(tui);
			const opened = asOpenSearch(tui.activeSearch);
			if (!opened) return undefined;
			opened.showQuery(query);
			// pi focuses its search box; copy mode keeps the keyboard.
			opened.unfocus();
			updateSearchQuery.call(tui, query);
			tui.renderNow();

			const found = asOpenSearch(tui.activeSearch);
			if (!found) return undefined;
			const index = pickMatch(found.matches, from, direction);
			const at = found.matches[index];
			if (!at) return undefined;
			// Make it pi's current match, the one drawn in the current-match style, and stop pi from
			// picking a different one on the next render.
			found.state.selectedIndex = index;
			found.state.selectedKey = undefined;
			found.state.selectionMode = "retain";
			found.showResult(index, found.matches.length);
			tui.requestRender();
			return { at, index, total: found.matches.length };
		},
		closeSearch: () => {
			closeSearch.call(tui);
		},
		selectedText() {
			const text: unknown = getActiveSelectionText.call(tui);
			return typeof text === "string" ? text : undefined;
		},
		async copyText(text) {
			return (await copyTextToClipboard.call(tui, text)) === true;
		},
		scrollToEnd: () => view().scrollToEnd(),
		render: () => tui.requestRender(),
	};
}
