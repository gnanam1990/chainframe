import { describe, expect, it } from "vitest";
import { decodeBlock, encodeBlock, LIMITS, nodeCount } from "../src/bytecode";
import { fixtureLibrary } from "../src/conformance/fixtures";
import { compileProgram, createFrameStreamer } from "../src/framer";

const program = `root = Stack([head, stats, chart, next])
head = Card("Release 1.4", [Text("Ships Friday", "heading"), Tag("on track", "green")])
stats = Stack([Metric("Open bugs", 3), Metric("Merged PRs", 41)], "row")
chart = BarChart("PRs per day", ["Mon", "Tue", "Wed"], [4, 9, 6])
next = Card("Next", [ProgressBar("Tests", 87, 100), Button("Open board")])
`;

const chunks = (text: string, size: number) =>
	Array.from({ length: Math.ceil(text.length / size) }, (_, i) =>
		text.slice(i * size, (i + 1) * size),
	);

describe("frame streamer", () => {
	it("compiles each root child to one block, in order", () => {
		const { blocks } = compileProgram(program);
		expect(blocks.map((b) => b.id)).toEqual(["head", "stats", "chart", "next"]);
		expect(blocks[0]).toMatchObject({
			kind: "block",
			node: { t: "card", title: "Release 1.4" },
		});
		expect(blocks[1].node).toMatchObject({
			t: "stack",
			row: true,
			kids: [{ t: "metric", value: "3" }, { t: "metric" }],
		});
		expect(blocks[2].node).toMatchObject({
			t: "bars",
			items: [{ label: "Mon", value: 4 }, {}, {}],
		});
		expect(blocks[3].node).toMatchObject({
			kids: [
				{ t: "progress", pct: 87 },
				{ t: "button", label: "Open board" },
			],
		});
	});

	it("emits blocks while the program streams, and the stream equals the batch", () => {
		const streamer = createFrameStreamer({});
		const early: string[] = [];
		for (const c of chunks(program, 16))
			early.push(...streamer.push(c).map((b) => b.id));
		const { blocks } = streamer.end();
		expect(early.length).toBeGreaterThan(0);
		expect(early).toContain("head");
		const batch = compileProgram(program).blocks;
		expect(blocks.map(encodeBlock)).toEqual(batch.map(encodeBlock));
	});

	it("never emits a block before everything above it", () => {
		const streamer = createFrameStreamer({});
		// "stats" arrives before "head": nothing can go on chain until "head" does.
		expect(
			streamer.push(`root = Stack([head, stats])\nstats = Metric("a", 1)\n`),
		).toEqual([]);
		const out = streamer.push(`head = Text("hello")\nx = 1\n`);
		expect(out.map((b) => b.id)).toEqual(["head", "stats"]);
	});

	it("appends an amendment when a statement already on chain is redefined", () => {
		const streamer = createFrameStreamer({});
		streamer.push(`root = Stack([a])\na = Text("first")\nb = 1\n`);
		streamer.push(`a = Text("second")\n`);
		const { blocks, amended } = streamer.end();
		expect(amended).toEqual(["a"]);
		const last = blocks.at(-1)!;
		expect(last).toMatchObject({
			kind: "amend",
			id: "a",
			node: { t: "text", text: "second" },
		});
	});

	it("maps components the chain cannot run to labelled host-only boxes", () => {
		const { blocks } = compileProgram(
			`root = Stack([f])\nf = Form("rsvp", [Input("email", "you@example.com")])\n`,
			// The fixture library has Form and Input; the Chainframe library does not offer them.
			{ library: fixtureLibrary() },
		);
		expect(blocks[0].node).toMatchObject({
			t: "form",
			name: "rsvp",
			kids: [{ t: "hostonly", component: "Input" }],
		});
	});

	it("produces blocks the reference decoder accepts", () => {
		for (const b of compileProgram(program).blocks)
			expect(decodeBlock(encodeBlock(b))).toEqual(b);
	});

	it("keeps a frame inside the contract budgets and says where it stopped", () => {
		const names = Array.from({ length: 80 }, (_, i) => `b${i}`);
		const long = "word ".repeat(80);
		const text = [
			`root = Stack([${names.join(", ")}])`,
			...names.map((n) => `${n} = Text("${long}")`),
		].join("\n");
		const { blocks } = compileProgram(text);
		const bytes = blocks.reduce((s, b) => s + encodeBlock(b).length, 0);
		const nodes = blocks.reduce(
			(s, b) => s + (b.node ? nodeCount(b.node) : 0),
			0,
		);
		expect(blocks.length).toBeLessThanOrEqual(LIMITS.maxBlocks);
		expect(bytes).toBeLessThanOrEqual(LIMITS.maxFrameBytes);
		expect(nodes).toBeLessThanOrEqual(LIMITS.maxFrameNodes);
		const last = blocks.at(-1)!;
		expect(last.node).toMatchObject({
			t: "hostonly",
			label: expect.stringMatching(/frame full/),
		});
		expect(blocks.length).toBeGreaterThan(10);
	});
});
