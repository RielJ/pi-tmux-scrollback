/**
 * Real pi-tui instances for contract tests: the dev dependency, plus the pi-tui inside the pi
 * installed on this machine when there is one, so a pi update that moves internals fails a test.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function installedTui(): string | undefined {
	const versionFile = join(homedir(), ".pi/agent/install/current-version");
	if (!existsSync(versionFile)) return undefined;
	const version = readFileSync(versionFile, "utf8").trim();
	const entry = join(homedir(), `.pi/agent/install/releases/${version}/node_modules/@earendil-works/pi-tui/dist/index.js`);
	return existsSync(entry) ? entry : undefined;
}

export const PI_TUI_BUILDS: readonly (readonly [label: string, specifier: string | undefined])[] = [
	["dev dependency", "@earendil-works/pi-tui"],
	["installed pi", installedTui()],
];

/** A terminal that renders nowhere and records what pi writes. */
export function fakeTerminal(columns: number, rows: number) {
	const written: string[] = [];
	return {
		written,
		columns, rows, kittyProtocolActive: false,
		start() {}, stop() {}, moveBy() {}, hideCursor() {}, showCursor() {},
		clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {},
		drainInput: async () => {}, setProgress() {},
		write(data: string) {
			written.push(data);
		},
	};
}
