import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	type CopyDoc,
	type CopyState,
	type Effect,
	initialState,
	normalizeKey,
	type Point,
	press,
	selectionRange,
} from "../src/copy-mode.ts";

/** A document from plain strings. A "界" cell takes two columns, like in a terminal. */
function doc(lines: string[], viewport = { top: 0, height: 4 }): CopyDoc {
	const rows = lines.map((line) => [...line].flatMap((ch) => (ch === "界" ? [ch, ""] : [ch])));
	return {
		lineCount: rows.length,
		viewportTop: viewport.top,
		viewportHeight: viewport.height,
		cells: (row) => rows[row] ?? [],
	};
}

/** Press each key in turn; returns the final state and every effect. */
function keys(d: CopyDoc, start: Point, ...pressed: string[]): { state: CopyState; effects: Effect[] } {
	let state = initialState(start);
	const effects: Effect[] = [];
	for (const key of pressed) {
		const out = press(state, key, d);
		state = out.state;
		effects.push(out.effect);
	}
	return { state, effects };
}

const at = (d: CopyDoc, start: Point, ...pressed: string[]): Point => {
	const { state } = keys(d, start, ...pressed);
	const range = selectionRange({ ...state, selection: { kind: "none" } }, d);
	assert.ok(range);
	return range.start;
};

describe("normalizeKey", () => {
	it("names printable keys by their character in legacy and kitty encodings", () => {
		assert.equal(normalizeKey("V"), "V");
		assert.equal(normalizeKey("\x1b[86;2u"), "V");
		assert.equal(normalizeKey("\x1b[106u"), "j");
		assert.equal(normalizeKey(" "), " ");
	});
	it("names control keys like pi-tui", () => {
		assert.equal(normalizeKey("\x15"), "ctrl+u");
		assert.equal(normalizeKey("\x1b[117;5u"), "ctrl+u");
		assert.equal(normalizeKey("\x1b"), "escape");
		assert.equal(normalizeKey("\r"), "enter");
	});
	it("ignores unknown escape sequences", () => {
		assert.equal(normalizeKey("\x1b[34~"), undefined);
	});
});

describe("motions", () => {
	const d = doc(["foo bar.baz", "", "  qux", "x"]);
	it("h j k l stay inside the document and keep the goal column", () => {
		assert.deepEqual(at(d, { row: 0, col: 8 }, "j"), { row: 1, col: 0 });
		assert.deepEqual(at(d, { row: 0, col: 8 }, "j", "j"), { row: 2, col: 4 });
		assert.deepEqual(at(d, { row: 0, col: 8 }, "j", "j", "j", "k", "k", "k"), { row: 0, col: 8 });
		assert.deepEqual(at(d, { row: 0, col: 0 }, "k", "h"), { row: 0, col: 0 });
		assert.deepEqual(at(d, { row: 3, col: 0 }, "j", "l"), { row: 3, col: 0 });
	});
	it("counts repeat a motion; 0 alone goes to the start of the line", () => {
		assert.deepEqual(at(d, { row: 0, col: 0 }, "3", "l"), { row: 0, col: 3 });
		assert.deepEqual(at(d, { row: 0, col: 0 }, "1", "0", "l"), { row: 0, col: 10 });
		assert.deepEqual(at(d, { row: 0, col: 5 }, "0"), { row: 0, col: 0 });
	});
	it("^ $ g G", () => {
		assert.deepEqual(at(d, { row: 2, col: 4 }, "^"), { row: 2, col: 2 });
		assert.deepEqual(at(d, { row: 0, col: 0 }, "$"), { row: 0, col: 10 });
		assert.deepEqual(at(d, { row: 0, col: 0 }, "$", "j", "j"), { row: 2, col: 4 });
		assert.deepEqual(at(d, { row: 2, col: 3 }, "g"), { row: 0, col: 0 });
		assert.deepEqual(at(d, { row: 0, col: 3 }, "G"), { row: 3, col: 0 });
	});
	it("w b e follow vi word classes and cross lines", () => {
		assert.deepEqual(at(d, { row: 0, col: 0 }, "w"), { row: 0, col: 4 });
		assert.deepEqual(at(d, { row: 0, col: 4 }, "w"), { row: 0, col: 7 });
		assert.deepEqual(at(d, { row: 0, col: 4 }, "W"), { row: 2, col: 2 });
		assert.deepEqual(at(d, { row: 0, col: 4 }, "e"), { row: 0, col: 6 });
		assert.deepEqual(at(d, { row: 0, col: 4 }, "E"), { row: 0, col: 10 });
		assert.deepEqual(at(d, { row: 2, col: 2 }, "b"), { row: 0, col: 8 });
		assert.deepEqual(at(d, { row: 2, col: 2 }, "B"), { row: 0, col: 4 });
		assert.deepEqual(at(d, { row: 3, col: 0 }, "w"), { row: 3, col: 0 });
	});
	it("H M L and page keys use the viewport", () => {
		const tall = doc(Array.from({ length: 100 }, (_, i) => `line ${i}`), { top: 40, height: 10 });
		assert.equal(at(tall, { row: 45, col: 0 }, "H").row, 40);
		assert.equal(at(tall, { row: 45, col: 0 }, "M").row, 44);
		assert.equal(at(tall, { row: 45, col: 0 }, "L").row, 49);
		assert.equal(at(tall, { row: 45, col: 0 }, "ctrl+u").row, 40);
		assert.equal(at(tall, { row: 45, col: 0 }, "ctrl+f").row, 55);
		assert.equal(at(tall, { row: 95, col: 0 }, "ctrl+d", "ctrl+d").row, 99);
	});
	it("never lands on the second column of a wide character", () => {
		const wide = doc(["a界b"]);
		assert.deepEqual(at(wide, { row: 0, col: 0 }, "l"), { row: 0, col: 1 });
		assert.deepEqual(at(wide, { row: 0, col: 0 }, "l", "l"), { row: 0, col: 3 });
		assert.deepEqual(at(wide, { row: 0, col: 3 }, "h"), { row: 0, col: 1 });
		assert.deepEqual(at(wide, { row: 0, col: 2 }), { row: 0, col: 1 });
	});
});

describe("selection", () => {
	const d = doc(["hello world", "a界b", "third"]);
	it("without a selection, highlights the cell under the cursor", () => {
		assert.deepEqual(selectionRange(initialState({ row: 1, col: 1 }), d), {
			start: { row: 1, col: 1 },
			end: { row: 1, col: 3 },
		});
	});
	it("v selects characters in either direction, including both ends", () => {
		const fwd = keys(d, { row: 0, col: 6 }, "v", "l", "l").state;
		assert.deepEqual(selectionRange(fwd, d), { start: { row: 0, col: 6 }, end: { row: 0, col: 9 } });
		const back = keys(d, { row: 0, col: 6 }, "v", "h").state;
		assert.deepEqual(selectionRange(back, d), { start: { row: 0, col: 5 }, end: { row: 0, col: 7 } });
		const v2 = keys(d, { row: 0, col: 6 }, "v", "l", "v").state;
		assert.equal(v2.selection.kind, "none");
	});
	it("V selects whole lines", () => {
		const state = keys(d, { row: 2, col: 3 }, "V", "k").state;
		assert.deepEqual(selectionRange(state, d), { start: { row: 1, col: 0 }, end: { row: 2, col: 5 } });
	});
	it("y yanks a selection; without one it exits", () => {
		assert.deepEqual(keys(d, { row: 0, col: 0 }, "v", "l", "y").effects.at(-1), { kind: "yank" });
		assert.deepEqual(keys(d, { row: 0, col: 0 }, "enter").effects.at(-1), { kind: "exit" });
	});
	it("escape and q exit at once, with or without a selection", () => {
		for (const key of ["escape", "q"]) {
			assert.deepEqual(keys(d, { row: 0, col: 0 }, key).effects.at(-1), { kind: "exit" });
			assert.deepEqual(keys(d, { row: 0, col: 0 }, "v", "l", key).effects.at(-1), { kind: "exit" });
			assert.deepEqual(keys(d, { row: 0, col: 0 }, "3", key).effects.at(-1), { kind: "exit" });
		}
	});
	it("swallows unbound keys without moving", () => {
		const { state, effects } = keys(d, { row: 0, col: 2 }, "x", "ctrl+x", "f1");
		assert.deepEqual(state.cursor, { row: 0, col: 2 });
		assert.ok(effects.every((effect) => effect.kind === "paint"));
	});
});

describe("search", () => {
	const d = doc(["one", "two"]);
	it("/ reads a query in the prompt and searches forward on enter", () => {
		const { state, effects } = keys(d, { row: 0, col: 0 }, "/", "f", "o", "x", "backspace", "o", "enter");
		assert.deepEqual(effects.at(-1), { kind: "search", query: "foo", direction: "forward" });
		assert.deepEqual(state.search, { query: "foo", direction: "forward" });
		assert.equal(state.input.kind, "keys");
	});
	it("keys typed in the prompt never move the cursor", () => {
		const { state } = keys(d, { row: 0, col: 0 }, "?", "j", "k", "G");
		assert.deepEqual(state.cursor, { row: 0, col: 0 });
		assert.deepEqual(state.input, { kind: "prompt", direction: "backward", text: "jkG" });
	});
	it("n repeats the direction; N and p reverse it", () => {
		const searched = ["?", "e", "r", "r", "enter"];
		assert.deepEqual(keys(d, { row: 0, col: 0 }, ...searched, "n").effects.at(-1), {
			kind: "search",
			query: "err",
			direction: "backward",
		});
		for (const key of ["N", "p"]) {
			assert.deepEqual(keys(d, { row: 0, col: 0 }, ...searched, key).effects.at(-1), {
				kind: "search",
				query: "err",
				direction: "forward",
			});
		}
	});
	it("an empty prompt repeats the last query; escape and backspace on empty cancel", () => {
		assert.deepEqual(keys(d, { row: 0, col: 0 }, "/", "a", "enter", "?", "enter").effects.at(-1), {
			kind: "search",
			query: "a",
			direction: "backward",
		});
		assert.equal(keys(d, { row: 0, col: 0 }, "/", "a", "escape").state.input.kind, "keys");
		assert.equal(keys(d, { row: 0, col: 0 }, "/", "backspace").state.input.kind, "keys");
		assert.equal(keys(d, { row: 0, col: 0 }, "n").effects.at(-1)?.kind, "paint");
	});
});
