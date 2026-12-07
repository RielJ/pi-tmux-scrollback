/**
 * Copy mode inside pi: connects the pure key state machine (copy-mode.ts) to pi's own transcript
 * view, selection, search and clipboard (pi-screen.ts). No second copy of the transcript exists;
 * every key press reads the live transcript and moves pi's selection.
 */
import { type CopyState, type Effect, initialState, normalizeKey, press, selectionRange } from "./copy-mode.ts";
import type { PiScreen, SearchHit } from "./pi-screen.ts";

export interface NativeDeps {
	screen: PiScreen;
	/** Shows copy-mode state in pi's footer; undefined clears it. */
	setStatus(text: string | undefined): void;
	/** Also puts yanked text in the tmux paste buffer, so prefix-] pastes it. */
	setTmuxBuffer(text: string): Promise<void>;
}

export interface NativeCopyMode {
	/** Handles one terminal input. Returns false when the input should reach pi (mouse events). */
	handle(data: string): boolean;
	/** Leaves copy mode without copying. */
	exit(): void;
}

/** SGR and legacy mouse reports. Copy mode lets them through so the wheel and drag still work. */
const isMouse = (data: string): boolean => data.startsWith("\x1b[<") || data.startsWith("\x1b[M");

export function statusText(state: CopyState, lineCount: number, hit: SearchHit | undefined): string {
	if (state.input.kind === "prompt") return `${state.input.direction === "forward" ? "/" : "?"}${state.input.text}▏`;
	const parts = ["COPY MODE"];
	if (state.selection.kind !== "none") parts.push(state.selection.kind === "line" ? "[line]" : "[sel]");
	if (state.input.count > 0) parts.push(String(state.input.count));
	parts.push(`${state.cursor.row + 1}/${lineCount}`);
	if (state.search) parts.push(hit ? `${state.search.query} ${hit.index + 1} of ${hit.total}` : `${state.search.query}: not found`);
	return parts.join(" ");
}

/** Enters copy mode with the cursor at the start of the last visible row, like tmux. */
export function startNativeCopyMode(deps: NativeDeps, onExit: () => void): NativeCopyMode {
	const { screen } = deps;
	const followed = screen.isFollowing();
	const first = screen.snapshot();
	// Stop following new output while copying, so the view holds still.
	screen.reveal(first.viewportTop, "nearest");
	let state = initialState({ row: Math.max(0, first.viewportTop + first.viewportHeight - 1), col: 0 });
	state = { ...state, cursor: { row: Math.min(state.cursor.row, Math.max(0, first.lineCount - 1)), col: 0 } };
	let hit: SearchHit | undefined;
	let done = false;

	const paint = (): void => {
		const doc = screen.snapshot();
		screen.reveal(state.cursor.row, "nearest");
		screen.highlight(selectionRange(state, doc));
		deps.setStatus(statusText(state, doc.lineCount, hit));
	};

	const exit = (): void => {
		if (done) return;
		done = true;
		screen.highlight(undefined);
		screen.closeSearch();
		if (followed) screen.scrollToEnd();
		deps.setStatus(undefined);
		screen.render();
		onExit();
	};

	const yank = (): void => {
		const text = screen.selectedText();
		exit();
		if (!text) return;
		void screen.copyText(text);
		void deps.setTmuxBuffer(text).catch(() => {});
	};

	const run = (effect: Effect): void => {
		switch (effect.kind) {
			case "paint":
				paint();
				return;
			case "search": {
				hit = screen.search(effect.query, state.cursor, effect.direction);
				if (hit) {
					state = { ...state, cursor: hit.at };
					screen.reveal(hit.at.row, "center");
				}
				paint();
				return;
			}
			case "yank":
				yank();
				return;
			case "exit":
				exit();
				return;
			default: {
				const unreachable: never = effect;
				return unreachable;
			}
		}
	};

	paint();
	return {
		handle(data) {
			if (done) return false;
			if (isMouse(data)) return false;
			const key = normalizeKey(data);
			if (key === undefined) return true;
			const result = press(state, key, screen.snapshot());
			state = result.state;
			run(result.effect);
			return true;
		},
		exit,
	};
}
