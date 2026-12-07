/**
 * Contract tests: piScreen against a real pi-tui. Every member copy mode uses is private in pi-tui,
 * so these are what catch a pi update that renames or reshapes one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TUI } from "@earendil-works/pi-tui";

import { piScreen } from "../src/pi-screen.ts";
import { fakeTerminal, PI_TUI_BUILDS } from "./pi-tui.ts";

describe("piScreen", () => {
	it("is undefined in regular mode and when pi internals are missing", () => {
		assert.equal(piScreen({ mode: "regular" } as unknown as TUI), undefined);
		assert.equal(piScreen({ mode: "fullscreen" } as unknown as TUI), undefined);
	});

	for (const [label, specifier] of PI_TUI_BUILDS) {
		it(`drives pi's view, search, selection and clipboard (${label})`, { skip: specifier === undefined }, async (t) => {
			const mod = await import(specifier!);
			const terminal = fakeTerminal(40, 6);
			const tui = new mod.TuiAltScreen(terminal);
			// The same layout pi's chat viewport builds: a primary transcript view above a fixed dock.
			const transcript = new mod.Container();
			for (let i = 0; i < 50; i++) transcript.addChild(new mod.Text(`line ${i} ${i % 10 === 7 ? "needle" : ""}`, 0, 0));
			const view = new mod.ScrollView(transcript, { follow: "end", primary: true });
			tui.setLayoutRoot(
				new mod.VStack([
					{ component: view, basis: 0, grow: 1, shrink: 1, minSize: 1 },
					{ component: new mod.Text("editor", 0, 0), basis: "auto", grow: 0, shrink: 1, minSize: 1 },
				]),
			);
			tui.start();
			t.after(() => tui.stop());
			tui.renderNow();

			const screen = piScreen(tui);
			assert.ok(screen, "a member copy mode needs is missing: pi-tui internals changed");

			const doc = screen.snapshot();
			assert.equal(doc.lineCount >= 50, true, `only ${doc.lineCount} rows`);
			assert.ok(doc.viewportHeight > 0);
			const row = doc.lines.findIndex((line) => line.includes("line 27 "));
			assert.ok(row >= 0);

			// Search uses pi's matcher and selects the match after the cursor, in both directions.
			const forward = screen.search("needle", { row, col: 0 }, "forward");
			assert.ok(forward, "no match");
			assert.equal(forward.total, 5);
			assert.equal(forward.at.row, row, "first match at or after the cursor's row");
			const backward = screen.search("needle", forward.at, "backward");
			assert.equal(backward?.at.row, doc.lines.findIndex((line) => line.includes("line 17 ")));
			tui.renderNow();
			assert.equal(tui.activeSearch.selectedIndex, backward?.index, "pi keeps copy mode's current match");

			// Revealing a row that is already visible still stops following, so new output doesn't move the view.
			screen.closeSearch();
			screen.scrollToEnd();
			tui.renderNow();
			assert.equal(screen.isFollowing(), true);
			const atEnd = screen.snapshot();
			screen.reveal(atEnd.viewportTop + atEnd.viewportHeight - 1, "nearest");
			assert.equal(screen.isFollowing(), false);
			for (let i = 50; i < 55; i++) transcript.addChild(new mod.Text(`line ${i}`, 0, 0));
			tui.renderNow();
			assert.equal(screen.snapshot().viewportTop, atEnd.viewportTop, "view held still while new output arrived");

			// Scrolling and selection go through pi's own view and selection text.
			screen.reveal(0, "nearest");
			assert.equal(screen.snapshot().viewportTop, 0);
			screen.highlight({ start: { row: 0, col: 0 }, end: { row: 1, col: 40 } });
			assert.match(screen.selectedText() ?? "", /^line 0\s*\nline 1/);
			screen.highlight(undefined);
			assert.equal(screen.selectedText() ?? "", "");

			// With no injected clipboard, pi copies with OSC 52.
			assert.equal(await screen.copyText("hi"), true);
			assert.ok(terminal.written.some((data) => data.includes(`\x1b]52;c;${Buffer.from("hi").toString("base64")}`)));

			screen.closeSearch();
			assert.equal(tui.activeSearch, undefined);
		});
	}
});
