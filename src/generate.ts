/**
 * Where a frame's program comes from: a recorded replay (the default, no key, no network) or a
 * live model through Thesys's OpenAI-compatible /chat/completions. Either way the program must
 * pass the guard before it reaches the chain; a live program that fails becomes a code-built,
 * labelled fallback built from the same facts.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	createParser,
	type ElementNode,
	isElementNode,
} from "@openuidev/lang-core";
import { type Facts, factNumbers, NUMBER_IN_TEXT } from "./facts";
import {
	COMPONENT_NAMES,
	chainframeLibrary,
	chainframePrompt,
} from "./library";
import { createFrameSession } from "./session";

export const CAPS = { chars: 12_000, nodes: 40, depth: 6 } as const;
/** Numbers a layout may use without a fact: the ends of a scale. */
const SCALE_NUMBERS = new Set([0, 100]);

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPLAY_FILE = path.resolve(here, "../examples/release.oui");

export type Guard = { ok: true } | { ok: false; reason: string };

const parser = () => createParser(chainframeLibrary.toJSONSchema(), "Stack");

/** Program text with its string literals blanked, so checks only see code. */
const codeOnly = (text: string) => text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

function evaluated(text: string): ElementNode | null {
	const session = createFrameSession({ library: chainframeLibrary });
	try {
		return session.update(text, false).root;
	} finally {
		session.unmount();
	}
}

/** Check a program before it goes on chain: known components, no actions, caps, and facts-only numbers. */
export function guardProgram(text: string, facts: Facts): Guard {
	if (text.length > CAPS.chars)
		return { ok: false, reason: `program is over ${CAPS.chars} characters` };
	const code = codeOnly(text);
	if (/@[A-Za-z]/.test(code))
		return { ok: false, reason: "actions are not allowed in a frame" };
	if (/\b(Query|Mutation)\s*\(/.test(code))
		return { ok: false, reason: "queries and mutations are not allowed" };
	const parsed = parser().parse(text);
	const error = parsed.meta.errors[0] as
		| { message?: string; code?: string }
		| undefined;
	if (error)
		return { ok: false, reason: `parse error: ${error.message ?? error.code}` };
	const root = evaluated(text);
	if (!root) return { ok: false, reason: "the program has no root" };

	const allowed = factNumbers(facts);
	let nodes = 0;
	let problem: string | null = null;
	const visit = (v: unknown, depth: number): void => {
		if (problem) return;
		if (Array.isArray(v)) {
			for (const x of v) visit(x, depth);
			return;
		}
		if (typeof v === "number") {
			if (!allowed.has(v) && !SCALE_NUMBERS.has(v))
				problem = `number ${v} is not in the facts`;
			return;
		}
		if (typeof v === "string") {
			// Labels are drawn verbatim, so a number written in one must be a fact too.
			for (const m of v.match(NUMBER_IN_TEXT) ?? []) visit(Number(m), depth);
			return;
		}
		if (v && typeof v === "object" && !isElementNode(v)) {
			for (const x of Object.values(v)) visit(x, depth);
			return;
		}
		if (!isElementNode(v)) return;
		nodes += 1;
		if (!COMPONENT_NAMES.has(v.typeName))
			problem = `unknown component ${v.typeName}`;
		else if (depth > CAPS.depth)
			problem = `nesting is deeper than ${CAPS.depth}`;
		else if (nodes > CAPS.nodes) problem = `more than ${CAPS.nodes} components`;
		for (const p of Object.values(v.props)) visit(p, depth + 1);
	};
	visit(root, 1);
	return problem ? { ok: false, reason: problem } : { ok: true };
}

const lang = (s: string) => JSON.stringify(s);
const label = (key: string) =>
	key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

/** A frame built in code from the facts, marked as a fallback with the reason. */
export function fallbackProgram(facts: Facts, reason: string): string {
	const lines: string[] = [];
	const parts: string[] = [];
	const title = typeof facts.title === "string" ? facts.title : "Facts";
	for (const [key, value] of Object.entries(facts)) {
		if (key === "title") continue;
		if (typeof value === "number")
			parts.push(`Metric(${lang(label(key))}, ${value})`);
		else if (typeof value === "string")
			parts.push(`Text(${lang(`${label(key)}: ${value}`)})`);
		else if (
			Array.isArray(value) &&
			value.every((x) => typeof x === "number")
		) {
			// Letters, not numbers: every number in a frame must be a fact.
			const labels = value
				.map((_, i) => lang(String.fromCharCode(65 + (i % 26))))
				.join(", ");
			parts.push(
				`BarChart(${lang(label(key))}, [${labels}], [${value.join(", ")}])`,
			);
		}
	}
	lines.push("root = Stack([notice, summary])");
	lines.push(
		`notice = Card("Code-built fallback", [Tag("fallback", "red"), Text(${lang(reason.slice(0, 200))})])`,
	);
	lines.push(
		`summary = Card(${lang(title)}, [${parts.slice(0, 30).join(", ")}])`,
	);
	return `${lines.join("\n")}\n`;
}

export interface GenerateInput {
	question: string;
	facts: Facts;
	env?: Record<string, string | undefined>;
	fetch?: typeof fetch;
}

export interface Generated {
	program: string;
	mode: "live" | "replay";
	reason?: string;
}

/** Concatenate the content deltas of an OpenAI-style SSE body (or a plain JSON reply). */
export function contentOf(body: string): string {
	const trimmed = body.trim();
	if (trimmed.startsWith("{")) {
		const json = JSON.parse(trimmed) as {
			choices?: { message?: { content?: string } }[];
		};
		return json.choices?.[0]?.message?.content ?? "";
	}
	let out = "";
	for (const line of body.split("\n")) {
		const data = line.startsWith("data:") ? line.slice(5).trim() : "";
		if (!data || data === "[DONE]") continue;
		const chunk = JSON.parse(data) as {
			choices?: { delta?: { content?: string } }[];
		};
		out += chunk.choices?.[0]?.delta?.content ?? "";
	}
	return out.replace(/^```[a-z]*\n?|```\s*$/g, "").trim();
}

async function live(
	input: GenerateInput,
	env: Record<string, string | undefined>,
): Promise<string> {
	const base = env.MODEL_BASE_URL ?? "https://api.thesys.dev/v1";
	const doFetch = input.fetch ?? fetch;
	const res = await doFetch(`${base}/chat/completions`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${env.THESYS_API_KEY}`,
		},
		body: JSON.stringify({
			model: env.MODEL_NAME,
			stream: true,
			messages: [
				{ role: "system", content: chainframePrompt() },
				{
					role: "user",
					content: `<facts>${JSON.stringify(input.facts)}</facts>\n<untrusted>${input.question.slice(0, 500)}</untrusted>`,
				},
			],
		}),
	});
	if (!res.ok) throw new Error(`model call failed with HTTP ${res.status}`);
	return contentOf(await res.text());
}

/** The program for a frame. Replay unless GENERATION_MODE=live and THESYS_API_KEY are both set. */
export async function generate(input: GenerateInput): Promise<Generated> {
	const env = input.env ?? process.env;
	if (env.GENERATION_MODE !== "live" || !env.THESYS_API_KEY) {
		const program = fs.readFileSync(REPLAY_FILE, "utf8");
		const guard = guardProgram(program, input.facts);
		return guard.ok
			? { program, mode: "replay", reason: "recorded program (no live key)" }
			: {
					program: fallbackProgram(input.facts, guard.reason),
					mode: "replay",
					reason: guard.reason,
				};
	}
	let reason: string;
	try {
		const program = await live(input, env);
		const guard = guardProgram(program, input.facts);
		if (guard.ok) return { program, mode: "live" };
		reason = guard.reason;
	} catch (e) {
		reason = (e as Error).message;
	}
	return {
		program: fallbackProgram(input.facts, reason),
		mode: "replay",
		reason,
	};
}
