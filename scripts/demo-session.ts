/**
 * Writes a made-up pi session for the demo recording and the end-to-end check, so neither needs
 * a model call or a real (private) transcript. Usage: node scripts/demo-session.ts <out.jsonl>
 */
import { writeFileSync } from "node:fs";

const out = process.argv[2];
if (!out) throw new Error("usage: node scripts/demo-session.ts <out.jsonl>");

const start = Date.parse("2026-12-07T09:00:00.000Z");
let clock = start;
let n = 0;
let parentId: string | null = null;
const lines: string[] = [
	JSON.stringify({ type: "session", version: 3, id: "demo-session", timestamp: new Date(start).toISOString(), cwd: "/home/demo/invoice-api" }),
];

const usage = { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, totalTokens: 1500, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function push(message: Record<string, unknown>): void {
	clock += 4000;
	const id = (++n).toString(16).padStart(8, "0");
	lines.push(JSON.stringify({ type: "message", id, parentId, timestamp: new Date(clock).toISOString(), message: { ...message, timestamp: clock } }));
	parentId = id;
}

const user = (text: string): void => push({ role: "user", content: text });
const say = (text: string): void =>
	push({ role: "assistant", content: [{ type: "text", text }], api: "anthropic-messages", provider: "anthropic", model: "claude-opus-5-5", usage, stopReason: "stop" });
function bash(command: string, output: string): void {
	const callId = `call_${n + 1}`;
	push({
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command } }],
		api: "anthropic-messages", provider: "anthropic", model: "claude-opus-5-5", usage, stopReason: "toolUse",
	});
	push({ role: "toolResult", toolCallId: callId, toolName: "bash", content: [{ type: "text", text: output }], isError: false });
}

const testLog = (failing: boolean): string =>
	[
		"> invoice-api@1.4.0 test",
		"> vitest run",
		"",
		...["totals", "tax", "currency", "pdf", "email", "webhooks", "auth", "rate-limit"].map((name, i) =>
			failing && (name === "email" || name === "webhooks")
				? ` ✗ src/${name}/${name}.test.ts (${3 + i} tests | 2 failed)\n   → connect ECONNREFUSED 127.0.0.1:6379`
				: ` ✓ src/${name}/${name}.test.ts (${3 + i} tests) ${40 + i * 13}ms`,
		),
		"",
		failing ? " Test Files  2 failed | 6 passed (8)" : " Test Files  8 passed (8)",
		failing ? "      Tests  4 failed | 48 passed (52)" : "      Tests  52 passed (52)",
	].join("\n");

user("The test suite started failing after I pulled main. Can you find out why?");
bash("npm test 2>&1 | tail -20", testLog(true));
say(
	"Two test files fail, and both with the same error: `connect ECONNREFUSED 127.0.0.1:6379`. Port 6379 is Redis. The email and webhook tests enqueue jobs, so they need a Redis server, and nothing is listening on that port.\n\nLet me check what changed on main.",
);
bash(
	"git log --oneline -5 -- src/queue docker-compose.yml",
	"9c1e2f4 feat(queue): move email and webhook delivery to a Redis-backed queue\n41ab7d0 chore: bump vitest to 4.1\n0d3e8a2 fix(tax): round half to even\n7f2b119 feat(pdf): add invoice footer\nb81c3e5 chore(ci): cache pnpm store",
);
bash(
	"git show 9c1e2f4 --stat",
	"commit 9c1e2f4\n\n    feat(queue): move email and webhook delivery to a Redis-backed queue\n\n docker-compose.yml          |  6 ++++++\n src/queue/connection.ts     | 18 ++++++++++++++\n src/email/send.ts           | 12 ++++-----\n src/webhooks/deliver.ts     | 14 +++++------\n .env.example                |  1 +\n 5 files changed, 43 insertions(+), 8 deletions(-)",
);
bash(
	"cat src/queue/connection.ts",
	'import { Redis } from "ioredis";\n\nconst url = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";\n\nexport const connection = new Redis(url, {\n  maxRetriesPerRequest: null,\n});\n\nconnection.on("error", (error) => {\n  console.error("redis connection failed", error);\n});',
);
say(
	"Found it. Commit `9c1e2f4` moved email and webhook delivery onto a Redis queue and added a `redis` service to `docker-compose.yml`. The tests now open a real Redis connection, so they fail with ECONNREFUSED unless Redis is running.\n\nTwo ways to fix it:\n\n1. **Start Redis before the tests**: `docker compose up -d redis`. Quick, but every developer and CI job needs Docker.\n2. **Use an in-memory Redis in tests**: replace the connection with `ioredis-mock` in the test setup. No Docker needed, and the tests stay fast.\n\nI recommend option 2 for unit tests. Want me to do that?",
);
user("Yes, do option 2.");
bash("npm install --save-dev ioredis-mock", "added 3 packages, and audited 412 packages in 2s\n\nfound 0 vulnerabilities");
bash(
	"cat test/setup.ts",
	'import { vi } from "vitest";\nimport RedisMock from "ioredis-mock";\n\nvi.mock("ioredis", () => ({ Redis: RedisMock }));',
);
bash("npm test 2>&1 | tail -20", testLog(false));
say(
	"All 52 tests pass. `test/setup.ts` now swaps `ioredis` for `ioredis-mock`, so the email and webhook tests no longer need a Redis server and the ECONNREFUSED errors are gone.\n\n## Changed\n- `test/setup.ts`: mock `ioredis` with `ioredis-mock`.\n- `package.json`: add `ioredis-mock` as a dev dependency.\n\nThe integration tests in `test/integration/` still use real Redis through `docker compose`, which is what you want there.",
);

writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`wrote ${lines.length} entries to ${out}`);
