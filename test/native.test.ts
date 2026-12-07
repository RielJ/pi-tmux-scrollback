import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Direction, Point, Range } from "../src/copy-mode.ts";
import { startNativeCopyMode } from "../src/native.ts";
import { pickMatch, type PiScreen, type SearchHit, type Snapshot, toCells } from "../src/pi-screen.ts";

/** A PiScreen over plain lines that records what copy mode asked pi to do. */
function fakeScreen(lines: string[], opts: { top: number; height: number; following?: boolean }) {
	const log = {
		top: opts.top,
		following: opts.following ?? true,
		highlight: undefined as Range | undefined,
		searchClosed: false,
		copied: [] as string[],
		buffer: [] as string[],
		status: [] as (string | undefined)[],
	};
	const matches = (query: string): Point[] =>
		lines.flatMap((line, row) => {
			const col = line.indexOf(query);
			return col < 0 ? [] : [{ row, col }];
		});
	const screen: PiScreen = {
		snapshot(): Snapshot {
			return {
				lines,
				lineCount: lines.length,
				viewportTop: log.top,
				viewportHeight: opts.height,
				cells: (row) => toCells(lines[row] ?? ""),
			};
		},
		isFollowing: () => log.following,
		reveal(row, how) {
			log.following = false;
			if (row >= log.top && row < log.top + opts.height) return;
			log.top = how === "center" ? Math.max(0, row - Math.floor(opts.height / 3)) : row < log.top ? row : row - opts.height + 1;
		},
		highlight(range) {
			log.highlight = range;
		},
		search(query: string, from: Point, direction: Direction): SearchHit | undefined {
			const all = matches(query);
			const index = pickMatch(all, from, direction);
			const at = all[index];
			return at && { at, index, total: all.length };
		},
		closeSearch() {
			log.searchClosed = true;
		},
		selectedText() {
			const r = log.highlight;
			if (!r) return undefined;
			const rows = lines.slice(r.start.row, r.end.row + 1);
			if (rows.length === 1) return rows[0]?.slice(r.start.col, r.end.col);
			return [rows[0]?.slice(r.start.col), ...rows.slice(1, -1), rows.at(-1)?.slice(0, r.end.col)].join("\n");
		},
		async copyText(text) {
			log.copied.push(text);
			return true;
		},
		scrollToEnd() {
			log.following = true;
		},
		render() {},
	};
	return { screen, log };
}

function start(lines: string[], top = 0, height = 3) {
	const { screen, log } = fakeScreen(lines, { top, height });
	let exited = false;
	const mode = startNativeCopyMode(
		{
			screen,
			setStatus: (text) => log.status.push(text),
			setTmuxBuffer: async (text) => {
				log.buffer.push(text);
			},
		},
		() => {
			exited = true;
		},
	);
	const keys = (...data: string[]) => data.forEach((d) => assert.equal(mode.handle(d), true, `consumed ${JSON.stringify(d)}`));
	return { mode, log, keys, exited: () => exited };
}

const LINES = ["alpha one", "bravo two", "charlie error", "delta", "echo error here", "foxtrot"];

describe("native copy mode", () => {
	it("opens on the last visible row and stops following output", () => {
		const { log } = start(LINES, 2, 3);
		assert.deepEqual(log.highlight, { start: { row: 4, col: 0 }, end: { row: 4, col: 1 } });
		assert.equal(log.following, false);
		assert.match(log.status.at(-1) ?? "", /^COPY MODE 5\/6$/);
	});

	it("searches backward with ?, cycles with n and p, and yanks the line with V y", async () => {
		const { log, keys, exited } = start(LINES, 3, 3);
		keys("?", "e", "r", "r", "o", "r");
		assert.equal(log.status.at(-1), "?error▏");
		keys("\r");
		// Cursor starts on row 5; the last match before it is row 4.
		assert.deepEqual(log.highlight?.start, { row: 4, col: 5 });
		assert.match(log.status.at(-1) ?? "", /error 2 of 2$/);
		keys("n");
		assert.equal(log.highlight?.start.row, 2);
		keys("p");
		assert.equal(log.highlight?.start.row, 4);
		keys("V", "y");
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(log.copied, ["echo error here"]);
		assert.deepEqual(log.buffer, ["echo error here"]);
		assert.equal(exited(), true);
		assert.equal(log.highlight, undefined);
		assert.equal(log.searchClosed, true);
		assert.equal(log.following, true, "returns to following output");
		assert.equal(log.status.at(-1), undefined);
	});

	it("q leaves without copying; input after exit is not consumed", () => {
		const { mode, log, keys, exited } = start(LINES);
		keys("v", "l", "q");
		assert.equal(exited(), true);
		assert.deepEqual(log.copied, []);
		assert.equal(mode.handle("j"), false);
	});

	it("lets mouse reports through to pi", () => {
		const { mode } = start(LINES);
		assert.equal(mode.handle("\x1b[<64;10;5M"), false);
	});

	it("reports a search with no match", () => {
		const { log, keys } = start(LINES);
		keys("/", "z", "z", "\r");
		assert.match(log.status.at(-1) ?? "", /zz: not found$/);
	});
});

describe("pickMatch", () => {
	const m = [{ row: 1, col: 0 }, { row: 3, col: 2 }, { row: 3, col: 8 }];
	it("finds the next match after the cursor and wraps", () => {
		assert.equal(pickMatch(m, { row: 3, col: 2 }, "forward"), 2);
		assert.equal(pickMatch(m, { row: 3, col: 8 }, "forward"), 0);
	});
	it("finds the previous match before the cursor and wraps", () => {
		assert.equal(pickMatch(m, { row: 3, col: 2 }, "backward"), 0);
		assert.equal(pickMatch(m, { row: 0, col: 0 }, "backward"), 2);
	});
	it("is -1 with no matches", () => {
		assert.equal(pickMatch([], { row: 0, col: 0 }, "forward"), -1);
	});
});

describe("toCells", () => {
	it("strips colors and gives wide characters two cells", () => {
		assert.deepEqual(toCells("\x1b[31ma漢b\x1b[0m"), ["a", "漢", "", "b"]);
	});
});
