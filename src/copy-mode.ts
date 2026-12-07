/**
 * Keyboard copy mode over a scrolled document, as a pure state machine. It knows nothing about pi:
 * `press` takes the current state, one normalized key and a read-only view of the document, and
 * returns the next state plus one effect for the caller to carry out (repaint, search, yank, exit).
 * The keys follow tmux's copy-mode-vi table.
 */
import { decodePrintableKey, isKeyRelease, parseKey } from "@earendil-works/pi-tui";

/** A cell position. `col` may exceed the row's width: it is the goal column kept across j/k. */
export interface Point {
	row: number;
	col: number;
}

export type Direction = "forward" | "backward";

export type Selection =
	| { kind: "none" }
	| { kind: "char"; anchor: Point }
	| { kind: "line"; anchorRow: number };

export type Input =
	| { kind: "keys"; count: number }
	| { kind: "prompt"; direction: Direction; text: string };

export interface CopyState {
	cursor: Point;
	selection: Selection;
	input: Input;
	/** The last search, repeated by n (same direction) and N or p (opposite). */
	search: { query: string; direction: Direction } | undefined;
}

export type Effect =
	| { kind: "paint" }
	| { kind: "search"; query: string; direction: Direction }
	| { kind: "yank" }
	| { kind: "exit" };

/** What copy mode reads from the document. Rows are wrapped display rows. */
export interface CopyDoc {
	readonly lineCount: number;
	readonly viewportTop: number;
	readonly viewportHeight: number;
	/** One entry per terminal column; the second column of a wide grapheme is "". */
	cells(row: number): readonly string[];
}

/** Half-open cell range: `end.col` is one past the last selected column. */
export interface Range {
	start: Point;
	end: Point;
}

/** Larger than any row, so `$` sticks to the end of the line across j/k like tmux. */
const END_OF_LINE = Number.MAX_SAFE_INTEGER;

export function initialState(cursor: Point): CopyState {
	return { cursor, selection: { kind: "none" }, input: { kind: "keys", count: 0 }, search: undefined };
}

/**
 * Turn raw terminal input into one key name: printable characters as themselves ("j", "V", "?"),
 * everything else as pi-tui names it ("ctrl+u", "escape", "enter"). Handles legacy and kitty
 * (CSI u) encodings, since tmux with extended-keys may send either. Undefined for key releases.
 */
export function normalizeKey(data: string): string | undefined {
	if (isKeyRelease(data)) return undefined;
	const printable = decodePrintableKey(data);
	if (printable !== undefined) return printable;
	const key = parseKey(data);
	if (key === "space") return " ";
	if (key !== undefined) return key;
	// A single character pi-tui has no name for, such as an emoji typed into the search prompt.
	return [...data].length === 1 && !/[\x00-\x1f\x7f]/.test(data) ? data : undefined;
}

export function press(state: CopyState, key: string, doc: CopyDoc): { state: CopyState; effect: Effect } {
	if (state.input.kind === "prompt") return promptKey(state, state.input, key);
	const count = Math.max(1, state.input.count);
	const reset: CopyState = { ...state, input: { kind: "keys", count: 0 } };
	const move = (cursor: Point) => ({ state: { ...reset, cursor }, effect: paint });
	const cursor = clampCol(doc, state.cursor);
	const half = Math.max(1, Math.floor(doc.viewportHeight / 2));

	if (/^[1-9]$/.test(key) || (key === "0" && state.input.count > 0)) {
		return { state: { ...state, input: { kind: "keys", count: state.input.count * 10 + Number(key) } }, effect: paint };
	}
	switch (key) {
		case "j":
		case "down":
			return move(vertical(doc, state.cursor, count));
		case "k":
		case "up":
			return move(vertical(doc, state.cursor, -count));
		case "h":
		case "left":
			return move(repeat(cursor, count, (p) => ({ row: p.row, col: prevCol(doc.cells(p.row), p.col) })));
		case "l":
		case "right":
			return move(repeat(cursor, count, (p) => ({ row: p.row, col: nextCol(doc.cells(p.row), p.col) })));
		case "0":
		case "home":
			return move({ row: cursor.row, col: 0 });
		case "^":
			return move({ row: cursor.row, col: firstNonBlank(doc.cells(cursor.row)) });
		case "$":
		case "end":
			return move({ row: cursor.row, col: END_OF_LINE });
		case "w":
		case "W":
			return move(repeat(cursor, count, (p) => wordForward(doc, p, key === "W")));
		case "b":
		case "B":
			return move(repeat(cursor, count, (p) => wordBackward(doc, p, key === "B")));
		case "e":
		case "E":
			return move(repeat(cursor, count, (p) => wordEnd(doc, p, key === "E")));
		case "g":
			return move({ row: 0, col: 0 });
		case "G":
			return move({ row: Math.max(0, doc.lineCount - 1), col: 0 });
		case "H":
			return move({ row: doc.viewportTop, col: 0 });
		case "M":
			return move({ row: doc.viewportTop + Math.floor((doc.viewportHeight - 1) / 2), col: 0 });
		case "L":
			return move({ row: doc.viewportTop + doc.viewportHeight - 1, col: 0 });
		case "ctrl+u":
			return move(vertical(doc, state.cursor, -half * count));
		case "ctrl+d":
			return move(vertical(doc, state.cursor, half * count));
		case "ctrl+b":
		case "pageUp":
			return move(vertical(doc, state.cursor, -doc.viewportHeight * count));
		case "ctrl+f":
		case "pageDown":
			return move(vertical(doc, state.cursor, doc.viewportHeight * count));
		case "v":
			return {
				state: { ...reset, selection: state.selection.kind === "char" ? { kind: "none" } : { kind: "char", anchor: cursor } },
				effect: paint,
			};
		case " ":
			return { state: { ...reset, selection: { kind: "char", anchor: cursor } }, effect: paint };
		case "V":
			return {
				state: { ...reset, selection: state.selection.kind === "line" ? { kind: "none" } : { kind: "line", anchorRow: cursor.row } },
				effect: paint,
			};
		case "y":
		case "enter":
			return { state: reset, effect: state.selection.kind === "none" ? exit : { kind: "yank" } };
		case "escape":
		case "q":
		case "ctrl+c":
			return { state: reset, effect: exit };
		case "/":
		case "?":
			return {
				state: { ...reset, input: { kind: "prompt", direction: key === "/" ? "forward" : "backward", text: "" } },
				effect: paint,
			};
		case "n":
		case "N":
		case "p": {
			if (!state.search) return { state: reset, effect: paint };
			const { query, direction } = state.search;
			return { state: reset, effect: { kind: "search", query, direction: key === "n" ? direction : flip(direction) } };
		}
		default:
			// Swallow unbound keys, as tmux copy mode does, so they never reach pi's editor.
			return { state: reset, effect: paint };
	}
}

function promptKey(
	state: CopyState,
	prompt: Extract<Input, { kind: "prompt" }>,
	key: string,
): { state: CopyState; effect: Effect } {
	const keys: Input = { kind: "keys", count: 0 };
	const withText = (text: string) => ({ state: { ...state, input: { ...prompt, text } }, effect: paint });
	switch (key) {
		case "enter": {
			// Like tmux, an empty prompt repeats the previous search in the new direction.
			const query = prompt.text || state.search?.query;
			if (!query) return { state: { ...state, input: keys }, effect: paint };
			const search = { query, direction: prompt.direction };
			return { state: { ...state, input: keys, search }, effect: { kind: "search", ...search } };
		}
		case "escape":
		case "ctrl+c":
			return { state: { ...state, input: keys }, effect: paint };
		case "backspace":
			return prompt.text ? withText(prompt.text.slice(0, -1)) : { state: { ...state, input: keys }, effect: paint };
		case "ctrl+u":
			return withText("");
		default:
			// Named keys such as "up" or "ctrl+x" are longer than one character; ignore them.
			return withText([...key].length === 1 ? prompt.text + key : prompt.text);
	}
}

/** The highlighted range: the selection, or the single cell under the cursor when there is none. */
export function selectionRange(state: CopyState, doc: CopyDoc): Range | undefined {
	if (doc.lineCount === 0) return undefined;
	const cursor = clampCol(doc, state.cursor);
	const selection = state.selection;
	switch (selection.kind) {
		case "none":
			return { start: cursor, end: { row: cursor.row, col: afterCell(doc.cells(cursor.row), cursor.col) } };
		case "char": {
			const anchor = clampCol(doc, selection.anchor);
			const [start, end] = before(anchor, cursor) ? [anchor, cursor] : [cursor, anchor];
			return { start, end: { row: end.row, col: afterCell(doc.cells(end.row), end.col) } };
		}
		case "line": {
			const top = Math.min(selection.anchorRow, cursor.row);
			const bottom = Math.max(selection.anchorRow, cursor.row);
			return { start: { row: top, col: 0 }, end: { row: bottom, col: doc.cells(bottom).length } };
		}
		default: {
			const unreachable: never = selection;
			return unreachable;
		}
	}
}

/** The cursor with its goal column clamped to the row and moved off the second half of a wide cell. */
export function clampCol(doc: CopyDoc, point: Point): Point {
	const row = Math.max(0, Math.min(doc.lineCount - 1, point.row));
	const cells = doc.cells(row);
	let col = Math.max(0, Math.min(Math.max(0, cells.length - 1), point.col));
	while (col > 0 && cells[col] === "") col--;
	return { row, col };
}

const paint: Effect = { kind: "paint" };
const exit: Effect = { kind: "exit" };

const flip = (direction: Direction): Direction => (direction === "forward" ? "backward" : "forward");
const before = (a: Point, b: Point): boolean => a.row < b.row || (a.row === b.row && a.col <= b.col);

function repeat(start: Point, count: number, step: (p: Point) => Point): Point {
	let p = start;
	for (let i = 0; i < count; i++) p = step(p);
	return p;
}

function vertical(doc: CopyDoc, cursor: Point, delta: number): Point {
	return { row: Math.max(0, Math.min(Math.max(0, doc.lineCount - 1), cursor.row + delta)), col: cursor.col };
}

function afterCell(cells: readonly string[], col: number): number {
	let end = col + 1;
	while (cells[end] === "") end++;
	return end;
}

function nextCol(cells: readonly string[], col: number): number {
	const end = afterCell(cells, col);
	return end < cells.length ? end : col;
}

function prevCol(cells: readonly string[], col: number): number {
	let c = col - 1;
	while (c > 0 && cells[c] === "") c--;
	return Math.max(0, c);
}

function firstNonBlank(cells: readonly string[]): number {
	const index = cells.findIndex((cell) => cell !== " " && cell !== "");
	return index < 0 ? 0 : index;
}

// Word motions. Classes: 0 blank (including line ends), 1 word characters, 2 punctuation.
// With `big` (W, B, E) every non-blank cell is class 1.
type Cls = 0 | 1 | 2;

function cls(doc: CopyDoc, p: Point, big: boolean): Cls {
	const cell = doc.cells(p.row)[p.col];
	if (cell === undefined || cell === " " || /^\s*$/u.test(cell)) return 0;
	if (big) return 1;
	return /^[\p{L}\p{N}\p{M}_]/u.test(cell) ? 1 : 2;
}

function next(doc: CopyDoc, p: Point): Point | undefined {
	const cells = doc.cells(p.row);
	const col = afterCell(cells, p.col);
	if (col < cells.length) return { row: p.row, col };
	return p.row + 1 < doc.lineCount ? { row: p.row + 1, col: 0 } : undefined;
}

function prev(doc: CopyDoc, p: Point): Point | undefined {
	if (p.col > 0) return { row: p.row, col: prevCol(doc.cells(p.row), p.col) };
	if (p.row === 0) return undefined;
	const cells = doc.cells(p.row - 1);
	return clampCol(doc, { row: p.row - 1, col: Math.max(0, cells.length - 1) });
}

function wordForward(doc: CopyDoc, p: Point, big: boolean): Point {
	let q: Point | undefined = p;
	const start = cls(doc, p, big);
	if (start !== 0) {
		while (q && q.row === p.row && cls(doc, q, big) === start) q = next(doc, q);
	}
	while (q && cls(doc, q, big) === 0) q = next(doc, q);
	return q ?? p;
}

function wordEnd(doc: CopyDoc, p: Point, big: boolean): Point {
	let q = next(doc, p);
	while (q && cls(doc, q, big) === 0) q = next(doc, q);
	if (!q) return p;
	const c = cls(doc, q, big);
	for (let n = next(doc, q); n && n.row === q.row && cls(doc, n, big) === c; n = next(doc, q)) q = n;
	return q;
}

function wordBackward(doc: CopyDoc, p: Point, big: boolean): Point {
	let q = prev(doc, p);
	while (q && cls(doc, q, big) === 0) q = prev(doc, q);
	if (!q) return p;
	const c = cls(doc, q, big);
	for (let n = prev(doc, q); n && n.row === q.row && cls(doc, n, big) === c; n = prev(doc, q)) q = n;
	return q;
}
