/**
 * Pure parts of pi-tmux-scrollback: reading the transcript out of pi's TUI, turning it
 * into bytes a tmux pane can replay, and the tmux commands and binding it relies on.
 */
import { CURSOR_MARKER, type TUI } from "@earendil-works/pi-tui";

/** Inline image escapes (kitty, iTerm2), the same prefixes pi-tui checks internally. */
const IMAGE_PREFIXES = ["\x1b_G", "\x1b]1337;File="];
const isImageLine = (line: string): boolean => IMAGE_PREFIXES.some((prefix) => line.includes(prefix));

/**
 * The key the tmux binding sends to pi: F20, a key no keyboard has, so it never collides with
 * a real keypress. tmux has no name for F20, so the binding sends the raw bytes.
 */
export const TRIGGER = "\x1b[34~";
/** Pane option the tmux binding checks. Set while pi with this extension runs in the pane. */
export const PANE_OPTION = "@pi_scrollback";
/** Prefix of the short-lived tmux session the fallback replays the transcript into. */
export const HIDDEN_SESSION = "_pi-scrollback";
/**
 * How long the replay pane idles after printing. The caller kills the session as soon as
 * copy-mode -s returns; the timeout only cleans up after a pi that died mid-press.
 */
const IDLE_SECONDS = "60";

/**
 * The prefix-[ binding for tmux.conf. It sends the trigger only when the pane has the option set
 * and still runs pi (node, bun or a compiled pi binary), so a stale option left by a crashed pi
 * never sends F20 to a shell. Everywhere else it is plain copy-mode.
 */
export const TMUX_BINDING = `bind-key [ if-shell -F '#{&&:#{${PANE_OPTION}},#{m/r:^(node|bun|pi)$,#{pane_current_command}}}' 'send-keys -H 1b 5b 33 34 7e' 'copy-mode'`;

/** True when some tmux binding uses this extension (`tmux list-keys` output). */
export function bindingInstalled(listKeys: string): boolean {
	return listKeys.includes(PANE_OPTION);
}

export type TranscriptSource = (width: number) => readonly string[];

/**
 * Pi's fullscreen TUI keeps the whole transcript in its primary scroll view and draws only the
 * visible slice. `getPrimaryScrollView` is private in pi-tui, so this checks its shape at runtime
 * and returns undefined when a pi update changes it. Used only by the replay fallback.
 */
export function transcriptSource(tui: TUI): TranscriptSource | undefined {
	if (tui.mode !== "fullscreen" || !("getPrimaryScrollView" in tui)) return undefined;
	const getView = tui.getPrimaryScrollView;
	if (typeof getView !== "function") return undefined;
	return (width) => {
		const view: unknown = getView.call(tui);
		if (typeof view !== "object" || view === null || !("render" in view)) return [];
		const render = view.render;
		if (typeof render !== "function") return [];
		const lines: unknown = render.call(view, width);
		return Array.isArray(lines) ? lines.filter((line) => typeof line === "string") : [];
	};
}

/**
 * Bytes to `cat` into the replay pane: cursor markers removed, inline images blanked (their
 * escape sequences are not text tmux can scroll), CRLF line ends, colors reset at the end.
 */
export function toReplay(lines: readonly string[]): string {
	const text = lines.map((line) => (isImageLine(line) ? "" : line.split(CURSOR_MARKER).join("")));
	return `${text.join("\r\n")}\x1b[0m`;
}

/** Name of the replay session for one press, unique per pi process and press. */
export function replaySessionName(pid: number, press: number): string {
	return `${HIDDEN_SESSION}-${pid}-${press}`;
}

/**
 * Shell command for the replay pane. It waits on `<channel>-go` so the caller can size the window
 * first (lines would wrap at the wrong width otherwise), prints the transcript, deletes the file,
 * signals `<channel>-done`, then idles briefly until the caller kills the session.
 */
export function replayCommand(file: string, channel: string): string {
	const go = shellQuote(`${channel}-go`);
	const done = shellQuote(`${channel}-done`);
	const path = shellQuote(file);
	return `tmux wait-for ${go}; stty -echo; cat ${path}; rm -f ${path}; tmux wait-for -S ${done}; exec sleep ${IDLE_SECONDS}`;
}

export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Enough history for the whole transcript, never below tmux's default of 2000. */
export function historyLimit(lineCount: number, rows: number): number {
	return Math.max(2000, lineCount + rows + 100);
}
