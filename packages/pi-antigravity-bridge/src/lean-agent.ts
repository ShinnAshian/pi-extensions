// Lean ACP agent (off by default, config.acp.leanAgent): stage a minimal
// custom agent into the isolated agy home so the spawned engine runs with
// agy's default components excluded — the model's tools become the generic
// call_mcp_tool wrapper reaching the bridge MCP server plus agy's native
// read_file (needed for large images agy offloads to a file, issue #89),
// instead of agy's full native tool set and default prompt (~19k tokens).
//
// Probe-verified on agy 1.6.4 (2026-12-26):
// - the frontmatter below yields the lean surface (the 689-vs-~19,300 input
//   token baseline was probed on 1.5.22 without tools; `read_file` adds
//   roughly 2-4k input tokens per request); `tools: [read_file]` adds ONLY
//   read_file (no default toolset resurrection: run_command, write_file,
//   edit_file, search_web and the subagent tools stay absent; call_mcp_tool,
//   list_resources, read_resource and manage_task remain);
// - large MCP tool-result images are offloaded by agy to a brain media file
//   and the model gets a "[Resource offloaded to file://...]" link; read_file
//   reads that file and the model can see the image (issue #89);
// - the mcpServers entry needs only the server NAME: session/new carries the
//   url and the credential header;
// - the agent file must exist before the agy process spawns (an unknown
//   --agent name makes session/new hang);
// - agent files staged INSIDE the --gemini-dir home are discovered, so the
//   lean agent never lands in the user's global agents dir.
// agy auto-updates, so there is no version gate for the pre-1.6.4 behavior
// where any tools key resurrected the default component set.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PI_DEFAULT_TOOL_NAMES } from "./builtin-tools.ts";

export const LEAN_AGENT_NAME = "pi-bridge-lean";

export interface LeanAgentTool {
	name: string;
	description?: string;
}

/** The compact-return discipline, shared verbatim by the lean agent body and
 *  the lean-off CODEMODE_NOTE (src/provider.ts) so the two surfaces cannot
 *  drift (issue #52). */
export const COMPACT_RETURN_SENTENCE =
	"Batch related steps into one script; compute and filter inside the script and return only what the answer needs.";

/** Body for the lean agent file, derived from the LIVE authorized bridge
 *  catalog at spawn time: the three runtime shapes (codemode bridged /
 *  defaults bridged / pair only) each get the protocol their surface needs.
 *  The default-agent prompt notes cannot serve here: they claim typed
 *  per-tool surfaces a lean agent never has. */
export function leanAgentBody({
	tools,
	directTools,
}: {
	tools: ReadonlyArray<LeanAgentTool>;
	directTools?: ReadonlyArray<string>;
	/** Accepted for upstream parity; fork always uses the compact codemode line. */
	codemodeDirect?: boolean;
}): string {
	const available = new Set(tools.map((t) => t.name));
	const direct = PI_DEFAULT_TOOL_NAMES.filter((n) => available.has(n));
	const directSet = new Set<string>(direct);
	const codemodeDirect = available.has("codemode")
		? [...new Set((directTools ?? []).filter((n) => n && n !== "codemode" && !directSet.has(n) && available.has(n)))]
		: [];
	const parts: string[] = [
		'You run embedded in pi as a lean agent: your pi tools are reached through call_mcp_tool, which reaches exactly one MCP server, "pi-bridge" (the pi extension bridge).',
		'Call it with ServerName "pi-bridge", ToolName set to the pi tool name, and Arguments set to that tool\'s arguments object.',
	];
	if (direct.length > 0) {
		parts.push(`Direct pi tools, call by ToolName with their arguments: ${direct.join(", ")}.`);
	}
	if (available.has("codemode")) {
		const extraDirect =
			codemodeDirect.length > 0
				? ` Direct pi tools alongside codemode (call directly by ToolName; use bridge_tool_info for schema if needed): ${codemodeDirect.join(", ")}.`
				: "";
		parts.push(
			`All pi tool work runs through ToolName "codemode": Arguments {"code": "<JavaScript source>"}. Scripts run pi-side as the body of an async function: top-level await and return work; call pi tools as tools.<name>(args) (tools.read, tools.bash, tools.edit, tools.write, tools.grep, tools.find, tools.ls, plus every extension tool); ALL_TOOLS lists every callable tool and searchTools("<query>") ranks them. Batch related steps into one script instead of many calls.${extraDirect}`,
		);
		parts.push(COMPACT_RETURN_SENTENCE);
	}
	parts.push(
		'Other pi tools (extensions) are not advertised by name: call ToolName "bridge_tool_info" with Arguments {"names":["*"]} to list them, or {"names":["<tool>"]} for one tool\'s schema, then run the tool by its ToolName.',
	);
	parts.push(
		'When a call answers STILL RUNNING with a callId, call ToolName "bridge_poll_result" with Arguments {"callId":"<id>"} until it settles. If the poll answer tells you to stop polling and end the turn, obey it: the settled result arrives as your next message.',
	);
	parts.push(
		"Your native task and subagent tools are not pi's: never delegate through native subagent tools, do the work yourself through the pi tools above, and keep results in your reply. The pi read tool returns image files as visible images. When a pi tool result says a resource was offloaded to a file:// link (large images are), call read_file with the local path (without the file:// prefix) to view it; use read_file only for offloaded resources, and keep workspace reads on the pi tools above. When you need the user's input, ask through pi's ask_user_question tool (discover it with bridge_tool_info).",
	);
	return `${parts.join("\n\n")}\n`;
}

/** Static frontmatter + body for the lean agent file. The mcpServers entry
 *  is deliberately NAME-ONLY: the bridge's session/new declaration carries
 *  the url and credential header; a url here would go stale per session. */
export function leanAgentMd(name: string, body: string): string {
	return [
		"---",
		`name: ${name}`,
		'description: "pi-bridge lean agent (pi tools + read_file)"',
		"mainAgent: true",
		"model: inherit",
		"subagent: false",
		"agents: []",
		"excludeDefaultComponents: true",
		"tools: [read_file]",
		"inheritCustomizations: false",
		"mcpServers:",
		"  - name: pi-bridge",
		"---",
		"",
		body,
	].join("\n");
}

export interface StageLeanAgentOptions {
	/** The staged home (stageAgyHome output). */
	stagedHome: string;
	name: string;
	body: string;
	/** Override for tests; defaults to ~/.gemini. */
	geminiHome?: string;
}

/** Write the lean agent INSIDE the staged home. stageAgyHome junctions the
 *  global agents dir when it exists; that junction must become a REAL dir
 *  here (the lean agent file must not leak into the user's global agents
 *  dir) with the user's own agents re-linked entry by entry so they stay
 *  discoverable. Cleanup rides the staged-home sweep: nothing to unregister. */
export function stageLeanAgentInHome(opts: StageLeanAgentOptions): void {
	const configDir = path.join(opts.stagedHome, "config");
	const stagedAgents = path.join(configDir, "agents");
	const globalAgents = path.join(opts.geminiHome ?? path.join(os.homedir(), ".gemini"), "config", "agents");
	fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
	try {
		if (fs.lstatSync(stagedAgents).isSymbolicLink()) fs.unlinkSync(stagedAgents);
	} catch (err) {
		// ENOENT: stageAgyHome found no global agents dir, nothing was linked.
		// Anything else (EPERM on a foreign junction) must fail the stage:
		// writing through a live link would land in the user's global dir.
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	fs.mkdirSync(stagedAgents, { recursive: true, mode: 0o700 });
	let userEntries: fs.Dirent[] = [];
	try {
		userEntries = fs.readdirSync(globalAgents, { withFileTypes: true });
	} catch {
		// No global agents dir: nothing to preserve.
	}
	for (const entry of userEntries) {
		// Never link our own name: the write below must land in the REAL dir
		// we just created, not through a link into the user's global agent.
		if (entry.name === opts.name) continue;
		if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
		const target = path.join(stagedAgents, entry.name);
		if (fs.existsSync(target)) continue;
		fs.symlinkSync(path.join(globalAgents, entry.name), target, "junction");
	}
	const leanDir = path.join(stagedAgents, opts.name);
	fs.mkdirSync(leanDir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(leanDir, "agent.md"), leanAgentMd(opts.name, opts.body), { mode: 0o600 });
}
