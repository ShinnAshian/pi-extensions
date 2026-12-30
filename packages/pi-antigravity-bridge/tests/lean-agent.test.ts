// Unit tests for the lean-agent module: live-set-driven body variants, the
// static frontmatter shape, and staging into an isolated ACP home.

import { describe, test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { leanAgentBody, leanAgentMd, LEAN_AGENT_NAME, stageLeanAgentInHome } from "../src/lean-agent.ts";
import { stageAgyHome } from "../src/acp/home.ts";

describe("lean-agent body", () => {
	test("defaults catalog: lists the direct tools and the discovery pair", () => {
		const body = leanAgentBody({
			tools: [
				{ name: "read" },
				{ name: "bash" },
				{ name: "powershell" },
				{ name: "edit" },
				{ name: "write" },
				{ name: "grep" },
				{ name: "find" },
				{ name: "ls" },
				{ name: "some_extension_tool" },
			],
		});
		assert.match(body, /call_mcp_tool/);
		assert.match(body, /ServerName "pi-bridge"/);
		assert.match(body, /ToolName/);
		assert.match(body, /Arguments/);
		// Every authorized default is named; every default is callable by name.
		for (const name of ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]) {
			assert.match(body, new RegExp(`\\b${name}\\b`));
		}
		assert.match(body, /bridge_tool_info/);
		assert.match(body, /"names":\["\*"\]/);
		assert.match(body, /bridge_poll_result/);
		assert.match(body, /STILL RUNNING/);
		// Codemode path must not appear when codemode is not bridged.
		assert.doesNotMatch(body, /tools\.read/);
	});

	test("codemode catalog: teaches the script path instead of direct calls", () => {
		const body = leanAgentBody({ tools: [{ name: "codemode" }, { name: "builtin_mcp_probe" }] });
		assert.match(body, /ToolName "codemode"/);
		assert.match(body, /"code"/);
		assert.match(body, /tools\.read/);
		assert.match(body, /ALL_TOOLS/);
		assert.match(body, /searchTools/);
		assert.match(body, /return only what the answer needs/);
		// No direct list when the defaults are not bridged.
		assert.doesNotMatch(body, /Direct pi tools/);
		assert.match(body, /bridge_tool_info/);
		assert.match(body, /bridge_poll_result/);
	});

	test("empty catalog: pair-only body still teaches the protocol", () => {
		const body = leanAgentBody({ tools: [] });
		assert.match(body, /call_mcp_tool/);
		assert.match(body, /bridge_tool_info/);
		assert.match(body, /bridge_poll_result/);
		assert.doesNotMatch(body, /Direct pi tools/);
		assert.doesNotMatch(body, /tools\.read/);
	});

	test("teaches read_file for resources agy offloads to a file, scoped to offloaded resources (issue #89)", () => {
		for (const body of [
			leanAgentBody({ tools: [{ name: "read" }] }),
			leanAgentBody({ codemodeDirect: true, tools: [{ name: "codemode", description: "CM" }] }),
			leanAgentBody({ tools: [] }),
		]) {
			assert.match(body, /offloaded to a file:\/\/ link/);
			assert.match(body, /call read_file with the local path \(without the file:\/\/ prefix\)/);
			assert.match(body, /use read_file only for offloaded resources/);
			assert.doesNotMatch(body, /your only tool is call_mcp_tool/);
			assert.doesNotMatch(body, /Your only native tool is read_file/);
		}
	});

	test("only lists defaults that are actually authorized", () => {
		const body = leanAgentBody({ tools: [{ name: "read" }, { name: "bash" }] });
		assert.match(body, /\bread\b/);
		assert.match(body, /\bbash\b/);
		assert.doesNotMatch(body, /\bgrep\b/);
	});

	test("codemode catalog with directTools lists only authorized extra direct tools", () => {
		const body = leanAgentBody({
			tools: [{ name: "codemode" }, { name: "ask_user_question" }, { name: "compress" }],
			directTools: ["ask_user_question", "compress", "compress", "codemode", "inactive_tool"],
		});
		assert.match(body, /Direct pi tools alongside codemode .*?: ask_user_question, compress\./);
		assert.doesNotMatch(body, /inactive_tool/);
	});

	test("directTools ignored when codemode is not bridged", () => {
		const body = leanAgentBody({
			tools: [{ name: "read" }, { name: "compress" }],
			directTools: ["compress"],
		});
		assert.doesNotMatch(body, /alongside codemode/);
		assert.doesNotMatch(body, /\bcompress\b/);
	});
});

describe("lean-agent frontmatter", () => {
	test("static shape: excludeDefaultComponents, tools [read_file], name-only mcpServers", () => {
		const md = leanAgentMd(LEAN_AGENT_NAME, "BODY TEXT");
		assert.match(md, /^---\n/);
		assert.match(md, /name: pi-bridge-lean\n/);
		assert.match(md, /excludeDefaultComponents: true\n/);
		assert.match(md, /inheritCustomizations: false\n/);
		assert.match(md, /mainAgent: true\n/);
		assert.match(md, /subagent: false\n/);
		assert.match(md, /agents: \[\]\n/);
		// The mcpServers entry carries ONLY the name: session/new supplies the
		// url and credential header (probe-nameonly, agy 1.5.22).
		assert.match(md, /mcpServers:\n\s+- name: pi-bridge\n/);
		assert.doesNotMatch(md, /url/);
		// agy 1.6.4 (probe-lean-image): tools: [read_file] adds ONLY read_file so
		// the model can open large images agy offloads to a file (issue #89); the
		// default native toolset stays excluded.
		const frontmatter = md.split("---\n")[1] ?? "";
		assert.match(frontmatter, /\ntools: \[read_file\]\n/);
		assert.doesNotMatch(frontmatter, /run_command|write_file|edit_file|search_web|invoke_subagent/);
		assert.equal((frontmatter.match(/^tools:/gm) ?? []).length, 1, "one top-level tools key");
		assert.doesNotMatch(frontmatter, /\n\s+tools:/, "no nested tools key under mcpServers");
		assert.doesNotMatch(frontmatter, /pi tools only/);
		assert.match(frontmatter, /description: "pi-bridge lean agent \(pi tools \+ read_file\)"/);
		assert.match(md, /---\n\nBODY TEXT\n?$/);
	});
});

describe("stageLeanAgentInHome", () => {
	function fakeGeminiHome(): { geminiHome: string; userAgentDir: string } {
		const geminiHome = fs.mkdtempSync(path.join(os.tmpdir(), "lean-gemini-"));
		const userAgentDir = path.join(geminiHome, "config", "agents", "user-own-agent");
		fs.mkdirSync(userAgentDir, { recursive: true });
		fs.writeFileSync(path.join(userAgentDir, "agent.md"), "---\nname: user-own-agent\n---\nUser agent.\n");
		return { geminiHome, userAgentDir };
	}

	test("replaces the staged agents junction and writes the lean agent inside the home", () => {
		const { geminiHome } = fakeGeminiHome();
		const staged = stageAgyHome({ geminiHome, parentDir: fs.mkdtempSync(path.join(os.tmpdir(), "lean-stage-")) });
		// stageAgyHome junctions the global agents dir into the staged config.
		assert.equal(fs.lstatSync(path.join(staged, "config", "agents")).isSymbolicLink(), true);

		stageLeanAgentInHome({ stagedHome: staged, name: LEAN_AGENT_NAME, body: "LEAN BODY", geminiHome });

		const agentsDir = path.join(staged, "config", "agents");
		assert.equal(fs.lstatSync(agentsDir).isSymbolicLink(), false);
		// The user's own agent stays reachable through a per-entry link.
		assert.equal(fs.lstatSync(path.join(agentsDir, "user-own-agent")).isSymbolicLink(), true);
		assert.equal(
			fs.readFileSync(path.join(agentsDir, "user-own-agent", "agent.md"), "utf8").includes("User agent."),
			true,
		);
		// The lean agent is a REAL dir inside the home: writes stay off the
		// user's global agents dir.
		const leanDir = path.join(agentsDir, LEAN_AGENT_NAME);
		assert.equal(fs.lstatSync(leanDir).isSymbolicLink(), false);
		assert.equal(fs.readFileSync(path.join(leanDir, "agent.md"), "utf8").includes("LEAN BODY"), true);
		// The global agents dir must NOT have received the lean agent.
		assert.equal(fs.existsSync(path.join(geminiHome, "config", "agents", LEAN_AGENT_NAME)), false);
		fs.rmSync(staged, { recursive: true, force: true });
		fs.rmSync(geminiHome, { recursive: true, force: true });
	});

	test("a global agent named like the lean agent is never written through", () => {
		const geminiHome = fs.mkdtempSync(path.join(os.tmpdir(), "lean-gemini-coll-"));
		const collisionDir = path.join(geminiHome, "config", "agents", LEAN_AGENT_NAME);
		fs.mkdirSync(collisionDir, { recursive: true });
		fs.writeFileSync(path.join(collisionDir, "agent.md"), "USER GLOBAL AGENT — MUST SURVIVE");
		const staged = stageAgyHome({ geminiHome, parentDir: fs.mkdtempSync(path.join(os.tmpdir(), "lean-stage-")) });

		stageLeanAgentInHome({ stagedHome: staged, name: LEAN_AGENT_NAME, body: "LEAN BODY", geminiHome });

		// The user's global file is byte-identical.
		assert.equal(
			fs.readFileSync(path.join(collisionDir, "agent.md"), "utf8"),
			"USER GLOBAL AGENT — MUST SURVIVE",
		);
		// The staged lean dir is a REAL dir holding OUR body, not a link.
		const leanDir = path.join(staged, "config", "agents", LEAN_AGENT_NAME);
		assert.equal(fs.lstatSync(leanDir).isSymbolicLink(), false);
		assert.equal(fs.readFileSync(path.join(leanDir, "agent.md"), "utf8").includes("LEAN BODY"), true);
		fs.rmSync(staged, { recursive: true, force: true });
		fs.rmSync(geminiHome, { recursive: true, force: true });
	});

	test("works when the global agents dir does not exist", () => {
		const geminiHome = fs.mkdtempSync(path.join(os.tmpdir(), "lean-gemini-empty-"));
		const staged = stageAgyHome({ geminiHome, parentDir: fs.mkdtempSync(path.join(os.tmpdir(), "lean-stage-")) });

		stageLeanAgentInHome({ stagedHome: staged, name: LEAN_AGENT_NAME, body: "LEAN BODY", geminiHome });

		const written = path.join(staged, "config", "agents", LEAN_AGENT_NAME, "agent.md");
		assert.equal(fs.readFileSync(written, "utf8").includes("LEAN BODY"), true);
		fs.rmSync(staged, { recursive: true, force: true });
		fs.rmSync(geminiHome, { recursive: true, force: true });
	});
});
