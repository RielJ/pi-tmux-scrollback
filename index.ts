/**
 * pi-tmux-scrollback: keyboard copy mode (prefix-[) over pi's fullscreen transcript.
 *
 * Fullscreen pi draws on the alternate screen, so tmux has no scrollback to copy from. With the
 * binding from the README in tmux.conf, prefix-[ in a pi pane sends F20 instead of entering tmux
 * copy mode. This extension then runs a vi-style copy mode inside pi: it moves pi's own selection
 * over pi's own transcript, searches with pi's transcript search and copies with pi's clipboard
 * path, plus the tmux paste buffer. Nothing is copied or replayed, so it opens in about 1 ms.
 *
 * Pi's selection and search members are private in pi-tui. If a pi update changes them, the
 * extension falls back to replaying the transcript into a short-lived hidden tmux session and
 * opening tmux copy mode over it (`copy-mode -s`). In regular mode it opens plain copy mode,
 * since tmux already has the scrollback there.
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
	historyLimit,
	PANE_OPTION,
	replayCommand,
	replaySessionName,
	TMUX_BINDING,
	toReplay,
	TRIGGER,
	transcriptSource,
} from "./src/logic.ts";
import { type NativeCopyMode, startNativeCopyMode } from "./src/native.ts";
import { piScreen } from "./src/pi-screen.ts";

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
	let tui: TUI | undefined;
	let stopInput: (() => void) | undefined;
	let native: NativeCopyMode | undefined;
	let warnedInternals = false;
	let checkedBinding = false;
	let busy = false;
	let presses = 0;

	const openNative = (ctx: ExtensionContext): boolean => {
		const screen = tui ? piScreen(tui) : undefined;
		if (!screen) return false;
		native = startNativeCopyMode(
			{
				screen,
				setStatus: (text) => ctx.ui.setStatus(NAME, text),
				setTmuxBuffer: async (text) => {
					await tmux("set-buffer", "--", text);
				},
			},
			() => {
				native = undefined;
			},
		);
		return true;
	};

	/** Fallback: replay the transcript into a hidden pane, copy-mode -s over it, kill the pane. */
	const openReplay = async (ctx: ExtensionContext): Promise<void> => {
		const source = tui ? transcriptSource(tui) : undefined;
		const lines = tui && source ? source(tui.terminal.columns) : [];
		if (!tui || lines.length === 0) {
			if (tui?.mode === "fullscreen" && !warnedInternals) {
				warnedInternals = true;
				ctx.ui.notify(`${NAME}: pi internals changed; copy mode shows the visible screen only`, "warning");
			}
			await tmux("copy-mode", "-t", pane);
			return;
		}
		if (!warnedInternals) {
			warnedInternals = true;
			ctx.ui.notify(`${NAME}: pi's selection API changed; using the slower tmux replay`, "warning");
		}
		const { columns, rows } = tui.terminal;
		const file = join(tmpdir(), `pi-scrollback-${process.pid}.ans`);
		writeFileSync(file, toReplay(lines), { mode: 0o600 });
		presses += 1;
		const session = replaySessionName(process.pid, presses);
		const channel = session;
		try {
			await tmux("new-session", "-d", "-s", session, "-n", "keep", "exec sleep 60");
			// history-limit applies to panes created after it is set.
			await tmux("set", "-t", session, "history-limit", String(historyLimit(lines.length, rows)));
			const replayPane = await tmux(
				"new-window", "-d", "-P", "-F", "#{pane_id}", "-t", `${session}:`, "-n", "replay",
				replayCommand(file, channel),
			);
			// resize-window also pins the window size (window-size manual), so no client resizes it.
			await tmux("resize-window", "-t", replayPane, "-x", String(columns), "-y", String(rows));
			await tmux("wait-for", "-S", `${channel}-go`);
			await tmux("wait-for", `${channel}-done`);
			// copy-mode -s copies the pane's history when it starts, so the pane can go right after.
			await tmux("copy-mode", "-s", replayPane, "-t", pane);
		} finally {
			await tmuxQuiet("kill-session", "-t", `=${session}`);
		}
	};

	const openCopyMode = async (ctx: ExtensionContext): Promise<void> => {
		if (openNative(ctx)) return;
		await openReplay(ctx);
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
			if (native) {
				// A second prefix-[ leaves copy mode, like a toggle.
				if (data === TRIGGER) {
					native.exit();
					return { consume: true };
				}
				return native.handle(data) ? { consume: true } : undefined;
			}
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
		native?.exit();
		stopInput?.();
		stopInput = undefined;
		void tmuxQuiet("set", "-p", "-u", "-t", pane, PANE_OPTION);
	});

	if (globalThis.__piTmuxScrollbackExit !== true) {
		globalThis.__piTmuxScrollbackExit = true;
		// Exit handlers must be synchronous. spawnSync reports failure in its result instead of
		// throwing; a failure only leaves a stale option, which the binding's command check covers.
		process.once("exit", () => {
			spawnSync("tmux", ["set", "-p", "-u", "-t", pane, PANE_OPTION], { timeout: 1000 });
		});
	}
}
