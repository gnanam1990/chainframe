import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type Anvil,
	connectChain,
	type FrameChain,
	isLocalRpc,
	startAnvil,
} from "../src/chain";
import { createFrameStreamer } from "../src/framer";
import { REPLAY_FILE } from "../src/generate";

let anvil: Anvil;
let chain: FrameChain;

beforeAll(async () => {
	anvil = await startAnvil();
	chain = await connectChain(anvil.url);
});
afterAll(() => anvil?.stop());

describe("local chain only", () => {
	it("knows which RPCs are on this machine", () => {
		expect(isLocalRpc("http://127.0.0.1:8545")).toBe(true);
		expect(isLocalRpc("http://localhost:8545")).toBe(true);
		expect(isLocalRpc("https://rpc.example.org")).toBe(false);
	});

	it("refuses a remote RPC before sending anything", async () => {
		await expect(connectChain("https://rpc.example.org")).rejects.toThrow(
			/non-local RPC/,
		);
	});
});

describe("streaming a program onto anvil", () => {
	it("appends one transaction per block and the contract draws the frame", async () => {
		const program = fs.readFileSync(REPLAY_FILE, "utf8");
		const id = await chain.mint();
		const streamer = createFrameStreamer();
		let sent = 0;
		for (let i = 0; i < program.length; i += 24) {
			for (const block of streamer.push(program.slice(i, i + 24))) {
				await chain.append(id, block);
				sent += 1;
			}
		}
		for (const block of streamer.end().blocks.slice(sent))
			await chain.append(id, block);
		await chain.seal(id);

		expect(await chain.blockCount(id)).toBe(5n);
		const svg = await chain.svg(id);
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg.endsWith("</svg>")).toBe(true);
		for (const text of [
			"Release 1.4",
			"on track",
			"demo data",
			"Open bugs",
			"41",
			"Tests passing 87%",
			"Open board",
		])
			expect(svg).toContain(text);
		expect(svg).toContain("sealed");

		const uri = await chain.tokenURI(id);
		const json = JSON.parse(
			Buffer.from(uri.split(",")[1], "base64").toString("utf8"),
		);
		expect(json.name).toBe(`Chainframe #${id}`);
		expect(
			Buffer.from(json.image.split(",")[1], "base64").toString("utf8"),
		).toBe(svg);
		expect(await chain.renderGas(id)).toBeLessThan(30_000_000n);
	});

	it("rejects malformed bytes on chain", async () => {
		const id = await chain.mint();
		await expect(
			chain.append(id, Uint8Array.from([0xcf, 1, 0, 0, 1, 0x41, 0x7e])),
		).rejects.toThrow();
		expect(await chain.blockCount(id)).toBe(0n);
	});
});
