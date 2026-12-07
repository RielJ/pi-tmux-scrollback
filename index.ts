/**
 * pi-tmux-scrollback: tmux copy mode (prefix-[) over pi's fullscreen transcript.
 *
 * Fullscreen pi draws on the alternate screen, so tmux has no scrollback to copy from. With the
 * binding from the README in tmux.conf, prefix-[ in a pi pane sends F20 instead of entering copy
 * mode. This extension then prints the whole transcript into a hidden tmux pane at the pi pane's
 * size and opens copy mode in the pi pane over it (`copy-mode -s`). Search (/ ?), n/N, selection,
 * yank and q all work as usual. The view is a snapshot taken when you press prefix-[.
 *
 * In regular mode, or if pi's internals change, it opens plain copy mode instead.
 */
import { execFile, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

import {
	bindingInstalled,
	HIDDEN_SESSION,
	historyLimit,
	PANE_OPTION,
	replayCommand,
	replayWindowName,
	TMUX_BINDING,
	toReplay,
	TRIGGER,
	transcriptSource,
} from "./src/logic.ts";

const NAME = "pi-tmux-scrollback";
const run = promisify(execFile);

async function tmux(...args: string[]): Promise<string> {
	const { stdout } = await run("tmux", args, { timeout: 5000 });
	return stdout.trim();
}

/** Best-effort tmux call: resolves to undefined instead of rejecting. */
async function tmuxQuiet(...args: string[]): Promise<string | undefined> {
	try {
		return await tmux(...args);
	} catch {
		return undefined;
	}
}

declare global {
	// oxlint-disable-next-line no-var -- global augmentation requires var.
	var __piTmuxScrollbackExit: boolean | undefined;
}

export default function piTmuxScrollback(pi: ExtensionAPI): void {
	const pane = process.env.TMUX_PANE;
	if (!pane) return;
	const windowName = replayWindowName(pane);
	const window = `${HIDDEN_SESSION}:${windowName}`;
	let tui: TUI | undefined;
	let stopInput: (() => void) | undefined;
	let warnedInternals = false;
	let checkedBinding = false;
	let busy = false;

	const openCopyMode = async (ctx: ExtensionContext): Promise<void> => {
		const source = tui ? transcriptSource(tui) : undefined;
		if (!tui || !source) {
			if (tui?.mode === "fullscreen" && !warnedInternals) {
				warnedInternals = true;
				ctx.ui.notify(`${NAME}: pi internals changed; copy mode shows the visible screen only`, "warning");
			}
			await tmux("copy-mode", "-t", pane);
			return;
		}
		const { columns, rows } = tui.terminal;
		const lines = source(columns);
		const file = join(tmpdir(), `pi-scrollback-${process.pid}.ans`);
		writeFileSync(file, toReplay(lines), { mode: 0o600 });
		const channel = `pi-scrollback-${process.pid}-${Date.now()}`;

		if ((await tmuxQuiet("has-session", "-t", `=${HIDDEN_SESSION}`)) === undefined) {
			await tmux("new-session", "-d", "-s", HIDDEN_SESSION, "-n", "keep", "exec sleep 2147483647");
		}
		// history-limit applies to panes created after it is set.
		await tmux("set", "-t", HIDDEN_SESSION, "history-limit", String(historyLimit(lines.length, rows)));
		await tmuxQuiet("kill-window", "-t", window);
		const replayPane = await tmux(
			"new-window", "-d", "-P", "-F", "#{pane_id}", "-t", `${HIDDEN_SESSION}:`,
			"-n", windowName, replayCommand(file, channel),
		);
		// resize-window also pins the window size (window-size manual), so no client resizes it.
		await tmux("resize-window", "-t", replayPane, "-x", String(columns), "-y", String(rows));
		await tmux("wait-for", "-S", `${channel}-go`);
		await tmux("wait-for", `${channel}-done`);
		await tmux("copy-mode", "-s", replayPane, "-t", pane);
	};

	/** Once per process, in fullscreen mode: say how to set up tmux if the binding is missing. */
	const checkBinding = async (ctx: ExtensionContext): Promise<void> => {
		if (checkedBinding || tui?.mode !== "fullscreen") return;
		checkedBinding = true;
		const keys = await tmuxQuiet("list-keys");
		if (keys === undefined || bindingInstalled(keys)) return;
		ctx.ui.notify(`${NAME}: add this line to ~/.tmux.conf, then run tmux source-file ~/.tmux.conf\n${TMUX_BINDING}`, "warning");
	};

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		// The widget factory is the one place an extension is handed pi's TUI object.
		ctx.ui.setWidget(NAME, (t) => {
			tui = t;
			setTimeout(() => {
				ctx.ui.setWidget(NAME, undefined);
				void checkBinding(ctx);
			}, 0);
			return { render: () => [], invalidate() {} };
		});
		void tmuxQuiet("set", "-p", "-t", pane, PANE_OPTION, "1");
		stopInput?.();
		stopInput = ctx.ui.onTerminalInput((data) => {
			if (data !== TRIGGER) return undefined;
			if (!busy) {
				busy = true;
				openCopyMode(ctx)
					.catch((error: unknown) => ctx.ui.notify(`${NAME}: ${String(error)}`, "error"))
					.finally(() => {
						busy = false;
					});
			}
			return { consume: true };
		});
	});

	pi.on("session_shutdown", () => {
		stopInput?.();
		stopInput = undefined;
		void tmuxQuiet("set", "-p", "-u", "-t", pane, PANE_OPTION);
		void tmuxQuiet("kill-window", "-t", window);
	});

	if (globalThis.__piTmuxScrollbackExit !== true) {
		globalThis.__piTmuxScrollbackExit = true;
		// Exit handlers must be synchronous. spawnSync reports failure in its result instead of
		// throwing; a failure only leaves a stale option, which the binding's command check covers.
		process.once("exit", () => {
			spawnSync("tmux", ["set", "-p", "-u", "-t", pane, PANE_OPTION], { timeout: 1000 });
			spawnSync("tmux", ["kill-window", "-t", window], { timeout: 1000 });
		});
	}
}
