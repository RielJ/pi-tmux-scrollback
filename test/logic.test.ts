import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { CURSOR_MARKER, type TUI } from "@earendil-works/pi-tui";

import {
	bindingInstalled,
	historyLimit,
	PANE_OPTION,
	replayCommand,
	replayWindowName,
	shellQuote,
	TMUX_BINDING,
	toReplay,
	TRIGGER,
	transcriptSource,
} from "../src/logic.ts";

const inTmux = Boolean(process.env.TMUX);

describe("toReplay", () => {
	it("joins with CRLF, strips cursor markers, blanks images, resets color", () => {
		const out = toReplay([`a${CURSOR_MARKER}b`, "\x1b_Ga=T;AAAA\x1b\\", "\x1b[31mred"]);
		assert.equal(out, "ab\r\n\r\n\x1b[31mred\x1b[0m");
	});
});

describe("tmux helpers", () => {
	it("names one replay window per pane", () => {
		assert.equal(replayWindowName("%12"), "pane-12");
	});
	it("quotes the path, prints it, deletes it, then idles", () => {
		assert.equal(shellQuote("/tmp/it's"), `'/tmp/it'\\''s'`);
		const cmd = replayCommand("/tmp/a b.ans", "ch-1");
		assert.match(cmd, /^tmux wait-for 'ch-1-go'; /);
		assert.match(cmd, /cat '\/tmp\/a b\.ans'; rm -f '\/tmp\/a b\.ans'; tmux wait-for -S 'ch-1-done'; exec sleep/);
	});
	it("keeps history for the whole transcript", () => {
		assert.equal(historyLimit(10, 24), 2000);
		assert.equal(historyLimit(5000, 50), 5150);
	});
	it("detects the binding in tmux list-keys output", () => {
		const listed = `bind-key -T prefix [ if-shell -F "#{&&:#{${PANE_OPTION}},...}" "send-keys -H 1b 5b 33 34 7e" copy-mode`;
		assert.equal(bindingInstalled(listed), true);
		assert.equal(bindingInstalled("bind-key -T prefix [ copy-mode"), false);
	});
	it("README shows the exact binding", () => {
		const readme = readFileSync(join(import.meta.dirname, "../README.md"), "utf8");
		assert.ok(readme.includes(TMUX_BINDING), `README.md lacks:\n${TMUX_BINDING}`);
	});
});

describe("tmux binding (live tmux)", { skip: !inTmux }, () => {
	it("the condition is true only for the option plus a pi process", () => {
		const condition = TMUX_BINDING.match(/-F '([^']+)'/)?.[1];
		assert.ok(condition);
		// Evaluate the condition with the pane values swapped for literals.
		const evaluate = (option: string, command: string): string =>
			execFileSync("tmux", ["display", "-p", condition.replace(`#{${PANE_OPTION}}`, option).replace("#{pane_current_command}", command)], {
				encoding: "utf8",
			}).trim();
		assert.equal(evaluate("1", "node"), "1");
		assert.equal(evaluate("1", "bun"), "1");
		assert.equal(evaluate("1", "pi"), "1");
		assert.equal(evaluate("1", "zsh"), "0");
		assert.equal(evaluate("1", "pinentry"), "0");
		assert.equal(evaluate("", "node"), "0");
	});
	it("the binding's bytes reach the pane as the trigger", () => {
		const session = `pts-test-${process.pid}`;
		try {
			execFileSync("tmux", ["new-session", "-d", "-s", session, "-x", "40", "-y", "5", "cat -v"]);
			execFileSync("tmux", ["send-keys", "-t", session, "-H", "1b", "5b", "33", "34", "7e"]);
			execFileSync("sleep", ["0.3"]);
			const screen = execFileSync("tmux", ["capture-pane", "-p", "-t", session], { encoding: "utf8" });
			assert.ok(screen.includes(TRIGGER.replace("\x1b", "^[")), screen);
		} finally {
			execFileSync("tmux", ["kill-session", "-t", session]);
		}
	});
});

describe("transcriptSource", () => {
	it("is undefined in regular mode and when pi internals are missing", () => {
		assert.equal(transcriptSource({ mode: "regular" } as unknown as TUI), undefined);
		assert.equal(transcriptSource({ mode: "fullscreen" } as unknown as TUI), undefined);
	});

	/** The pi-tui inside an installed pi, when one exists, so a pi update that moves internals fails here. */
	const installedTui = (): string | undefined => {
		const versionFile = join(homedir(), ".pi/agent/install/current-version");
		if (!existsSync(versionFile)) return undefined;
		const version = readFileSync(versionFile, "utf8").trim();
		const entry = join(homedir(), `.pi/agent/install/releases/${version}/node_modules/@earendil-works/pi-tui/dist/index.js`);
		return existsSync(entry) ? entry : undefined;
	};

	for (const [label, specifier] of [
		["dev dependency", "@earendil-works/pi-tui"],
		["installed pi", installedTui()],
	] as const) {
		it(`reads the whole transcript, not just the visible rows (${label})`, { skip: specifier === undefined }, async () => {
			const mod = await import(specifier!);
			const terminal = {
				columns: 40, rows: 5, kittyProtocolActive: false,
				start() {}, stop() {}, write() {}, moveBy() {}, hideCursor() {}, showCursor() {},
				clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {},
				drainInput: async () => {}, setProgress() {},
			};
			const tui = new mod.TuiAltScreen(terminal);
			for (let i = 0; i < 50; i++) tui.addChild(new mod.Text(`line ${i}`, 0, 0));
			const source = transcriptSource(tui);
			assert.ok(source, "getPrimaryScrollView missing: pi-tui internals changed");
			const text = source(40).join("\n");
			assert.match(text, /line 0\b/);
			assert.match(text, /line 49\b/);
		});
	}
});
