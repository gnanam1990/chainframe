import { describe, expect, it } from "vitest";
import {
	BLOCK_KIND,
	decodeBlock,
	encodeBlock,
	encodeString,
	type FrameBlock,
	LIMITS,
	MAGIC,
	nodeCount,
} from "../src/bytecode";

const card: FrameBlock = {
	kind: "block",
	id: "summary",
	node: {
		t: "card",
		title: "Release 1.4",
		kids: [
			{ t: "text", heading: false, text: "Ships Friday & stays <safe>" },
			{ t: "tag", color: "green", text: "on track" },
			{ t: "metric", label: "Open bugs", value: "3" },
			{ t: "progress", label: "Tests", pct: 87 },
			{
				t: "bars",
				title: "PRs per day",
				items: [
					{ label: "Mon", value: 4 },
					{ label: "Tue", value: 9 },
				],
			},
			{
				t: "table",
				cols: ["Name", "Owner"],
				rows: [
					["api", "Ana"],
					["web", "Bo"],
				],
			},
			{
				t: "stack",
				row: true,
				kids: [{ t: "button", primary: true, label: "Open" }, { t: "divider" }],
			},
			{
				t: "form",
				name: "rsvp",
				kids: [{ t: "hostonly", component: "Input", label: "email" }],
			},
			{ t: "raw", text: "42" },
		],
	},
};

describe("Chainframe bytecode (cf/1)", () => {
	it("starts every block with the magic, the version and the kind", () => {
		const bytes = encodeBlock(card);
		expect([...bytes.slice(0, 3)]).toEqual([MAGIC, 1, BLOCK_KIND.block]);
	});

	it("round-trips every node type through the reference decoder", () => {
		expect(decodeBlock(encodeBlock(card))).toEqual(card);
	});

	it("encodes amendments and removals", () => {
		const amend: FrameBlock = {
			kind: "amend",
			id: "x",
			node: { t: "divider" },
		};
		const removed: FrameBlock = { kind: "removed", id: "x" };
		expect(decodeBlock(encodeBlock(amend))).toEqual(amend);
		expect(decodeBlock(encodeBlock(removed))).toEqual(removed);
	});

	it("is deterministic", () => {
		expect(encodeBlock(card)).toEqual(encodeBlock(structuredClone(card)));
	});

	it("truncates long strings at a UTF-8 boundary and marks the cut", () => {
		const long = "é".repeat(LIMITS.maxString);
		const bytes = encodeString(long);
		const len = (bytes[0] << 8) | bytes[1];
		expect(len).toBeLessThanOrEqual(LIMITS.maxString);
		const text = new TextDecoder("utf-8", { fatal: true }).decode(
			bytes.slice(2),
		);
		expect(text.endsWith("…")).toBe(true);
	});

	it("replaces control characters, which are not valid in SVG text", () => {
		const bytes = encodeString("a\u0000b\u0007c\nd");
		expect(new TextDecoder().decode(bytes.slice(2))).toBe("a b c d");
	});

	it("rejects bad magic, unknown opcodes, truncation and trailing bytes", () => {
		const good = encodeBlock({
			kind: "block",
			id: "a",
			node: { t: "divider" },
		});
		const badMagic = Uint8Array.from(good);
		badMagic[0] = 0;
		expect(() => decodeBlock(badMagic)).toThrow(/magic/);
		const badOp = Uint8Array.from(good);
		badOp[badOp.length - 1] = 0x7e;
		expect(() => decodeBlock(badOp)).toThrow(/opcode/);
		expect(() => decodeBlock(good.slice(0, good.length - 1))).toThrow(
			/truncated/,
		);
		expect(() => decodeBlock(Uint8Array.from([...good, 0]))).toThrow(
			/trailing/,
		);
	});

	it("rejects control bytes inside strings", () => {
		const bytes = encodeBlock({
			kind: "block",
			id: "a",
			node: { t: "raw", text: "ok" },
		});
		const bad = Uint8Array.from(bytes);
		bad[bad.length - 1] = 0x01;
		expect(() => decodeBlock(bad)).toThrow(/control/);
	});

	it("refuses trees deeper than the limit", () => {
		let node: FrameBlock["node"] = { t: "divider" };
		for (let i = 0; i < LIMITS.maxDepth; i++)
			node = { t: "stack", row: false, kids: [node!] };
		expect(() => encodeBlock({ kind: "block", id: "deep", node })).toThrow(
			/depth/,
		);
	});

	it("refuses blocks over the size limit", () => {
		const kids = Array.from({ length: 60 }, () => ({
			t: "raw" as const,
			text: "x".repeat(400),
		}));
		expect(() =>
			encodeBlock({
				kind: "block",
				id: "big",
				node: { t: "stack", row: false, kids },
			}),
		).toThrow(/size/);
	});

	it("replaces the noncharacters U+FFFE and U+FFFF, which are not valid XML", () => {
		expect([...encodeString("a\uFFFEb\uFFFF").subarray(2)]).toEqual([
			...new TextEncoder().encode("a b "),
		]);
	});

	it("decoder refuses U+FFFF, like the contract", () => {
		const ok = encodeBlock({
			kind: "block",
			id: "u",
			node: { t: "text", heading: false, text: "abc" },
		});
		const bad = new Uint8Array([
			...ok.subarray(0, ok.length - 3),
			0xef,
			0xbf,
			0xbf,
		]);
		expect(() => decodeBlock(bad)).toThrow(/U\+FFFE|U\+FFFF|character/);
	});

	it("counts nodes the way the contract budgets them", () => {
		expect(
			nodeCount({
				t: "stack",
				row: true,
				kids: [
					{ t: "divider" },
					{ t: "card", title: "c", kids: [{ t: "divider" }] },
				],
			}),
		).toBe(4);
		expect(LIMITS.maxFrameNodes).toBe(1024);
		expect(LIMITS.maxFrameBytes).toBe(24576);
		expect(LIMITS.maxBlocks).toBe(64);
	});
});
