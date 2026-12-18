/**
 * The OpenUI 1.0 conformance run, in the shape of Inkback's runner (gnanam1990/inkback, MIT):
 *
 * - Level 1: parse and evaluate each program with lang-core and compare with expected.json.
 * - Level 2: replay each interaction case through a host session.
 * - Encoded (Chainframe): compile each program case to cf/1 blocks, streamed (the fixture's own
 *   chunks, else line by line) and in one batch. The blocks must match, and the reference decoder
 *   must accept every one.
 * - On-chain (Chainframe, needs anvil): append each case's blocks to a fresh frame. The contract
 *   must accept every block and draw an SVG that shows the case's short strings.
 */
import {
	decodeBlock,
	encodeBlock,
	type FrameBlock,
	type FrameNode,
	toHex,
} from "../bytecode";
import type { FrameChain } from "../chain";
import { compileProgram, createFrameStreamer } from "../framer";
import {
	FIXTURES_DIR,
	type FixtureCase,
	fixtureLibrary,
	loadCases,
} from "./fixtures";
import { runInteractionCase } from "./interactions";
import { programText, runProgramCase, runValidationCase } from "./programs";

export interface LevelResult {
	total: number;
	passed: number;
	failures: { id: string; diffs: string[] }[];
}

type Verdict = "pass" | "fail";

export interface ConformanceReport {
	fixtures: string;
	level1: LevelResult;
	level2: LevelResult;
	encoded: LevelResult;
	/** Empty (total 0) when the run had no chain. */
	onchain: LevelResult;
	cases: Record<
		string,
		{
			level1: Verdict;
			level2?: Verdict;
			encoded?: Verdict;
			onchain?: Verdict;
			blocks?: number;
			notes?: string[];
		}
	>;
}

const library = fixtureLibrary();

function runEncodeCase(c: FixtureCase): {
	diffs: string[];
	notes: string[];
	blocks: FrameBlock[];
} {
	const text = programText(c);
	const chunks: string[] = c.files["chunks.json"]
		? JSON.parse(c.files["chunks.json"])
		: text.split(/(?<=\n)/);
	const batch = compileProgram(text, { library });
	const streamer = createFrameStreamer({ library });
	for (const chunk of chunks) streamer.push(chunk);
	const streamed = streamer.end();
	const diffs: string[] = [];
	const notes: string[] = [];
	const hex = (bs: FrameBlock[]) => bs.map((b) => toHex(encodeBlock(b)));
	if (batch.amended.length)
		diffs.push(`batch compile amended ${batch.amended.join(", ")}`);
	if (streamed.amended.length)
		notes.push(
			`stream amended ${streamed.amended.join(", ")} (statement redefined after it went on chain)`,
		);
	else if (
		JSON.stringify(hex(streamed.blocks)) !== JSON.stringify(hex(batch.blocks))
	)
		diffs.push("streamed blocks differ from batch blocks");
	for (const b of batch.blocks) {
		try {
			decodeBlock(encodeBlock(b));
		} catch (e) {
			diffs.push(`block ${b.id}: ${(e as Error).message}`);
		}
	}
	return { diffs, notes, blocks: batch.blocks };
}

const escapeXml = (s: string) =>
	s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");

/** Strings short enough that the contract never wraps or cuts them. */
function shortStrings(
	node: FrameNode | undefined,
	out: string[] = [],
): string[] {
	if (!node) return out;
	const add = (...xs: string[]) => {
		for (const x of xs)
			if (x && x.length <= 8 && !x.includes(" ") && /^[\x20-\x7e]+$/.test(x))
				out.push(x);
	};
	switch (node.t) {
		case "stack":
		case "card":
		case "form":
			if (node.t === "card") add(node.title);
			if (node.t === "form") add(node.name);
			for (const k of node.kids) shortStrings(k, out);
			break;
		case "text":
		case "raw":
		case "tag":
			add(node.text);
			break;
		case "metric":
			add(node.label, node.value);
			break;
		case "button":
		case "progress":
			add(node.label);
			break;
		case "table":
			add(...node.cols, ...node.rows.flat());
			break;
		case "bars":
			add(node.title, ...node.items.map((i) => i.label));
			break;
		case "hostonly":
			add(node.component);
			break;
	}
	return out;
}

async function runChainCase(
	chain: FrameChain,
	blocks: FrameBlock[],
): Promise<string[]> {
	const id = await chain.mint();
	for (const b of blocks) await chain.append(id, b);
	await chain.seal(id);
	const svg = await chain.svg(id);
	const diffs: string[] = [];
	if (!svg.startsWith("<svg") || !svg.endsWith("</svg>"))
		diffs.push("not an SVG document");
	const opens = svg.split("<text").length - 1;
	const closes = svg.split("</text>").length - 1;
	if (opens !== closes)
		diffs.push(`unbalanced <text>: ${opens} open, ${closes} closed`);
	if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(svg))
		diffs.push("unescaped & in the SVG");
	for (const s of blocks.flatMap((b) => shortStrings(b.node)))
		if (!svg.includes(escapeXml(s))) diffs.push(`"${s}" is not drawn`);
	if (BigInt(blocks.length) !== (await chain.blockCount(id)))
		diffs.push("block count differs");
	return diffs;
}

const level = (): LevelResult => ({ total: 0, passed: 0, failures: [] });
function record(result: LevelResult, id: string, diffs: string[]): Verdict {
	result.total += 1;
	if (diffs.length) {
		result.failures.push({ id, diffs });
		return "fail";
	}
	result.passed += 1;
	return "pass";
}

const guard = (fn: () => string[]) => {
	try {
		return fn();
	} catch (e) {
		return [`threw: ${(e as Error).message}`];
	}
};

export async function runConformance(
	options: { chain?: FrameChain } = {},
): Promise<ConformanceReport> {
	const report: ConformanceReport = {
		fixtures: FIXTURES_DIR,
		level1: level(),
		level2: level(),
		encoded: level(),
		onchain: level(),
		cases: {},
	};
	for (const c of loadCases()) {
		if (c.files["validation.json"]) {
			report.cases[c.id] = {
				level1: record(
					report.level1,
					c.id,
					guard(() => runValidationCase(c)),
				),
			};
			continue;
		}
		const entry: ConformanceReport["cases"][string] = {
			level1: record(
				report.level1,
				c.id,
				guard(() => runProgramCase(c)),
			),
		};
		let blocks: FrameBlock[] = [];
		entry.encoded = record(
			report.encoded,
			c.id,
			guard(() => {
				const r = runEncodeCase(c);
				blocks = r.blocks;
				if (r.notes.length) entry.notes = r.notes;
				return r.diffs;
			}),
		);
		entry.blocks = blocks.length;
		if (options.chain) {
			let diffs: string[];
			try {
				diffs = await runChainCase(options.chain, blocks);
			} catch (e) {
				diffs = [`threw: ${(e as Error).message.split("\n")[0]}`];
			}
			entry.onchain = record(report.onchain, c.id, diffs);
		}
		if (c.files["interactions.json"]) {
			let diffs: string[];
			try {
				diffs = await runInteractionCase(c);
			} catch (e) {
				diffs = [`threw: ${(e as Error).message}`];
			}
			entry.level2 = record(report.level2, `${c.id}#interactions`, diffs);
		}
		report.cases[c.id] = entry;
	}
	return report;
}
