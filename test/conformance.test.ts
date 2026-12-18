import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Anvil, connectChain, startAnvil } from "../src/chain";
import { type ConformanceReport, runConformance } from "../src/conformance/run";

let anvil: Anvil;
let report: ConformanceReport;

beforeAll(async () => {
	anvil = await startAnvil();
	report = await runConformance({ chain: await connectChain(anvil.url) });
}, 180_000);
afterAll(() => anvil?.stop());

describe("OpenUI 1.0 conformance fixtures", () => {
	it("runs every case", () => {
		expect(report.level1.total).toBe(59);
		expect(report.level2.total).toBe(12);
	});

	it("passes every Level 1 (program) case", () => {
		expect(report.level1.failures).toEqual([]);
		expect(report.level1.passed).toBe(59);
	});

	it("passes every Level 2 (interaction) case on the host", () => {
		expect(report.level2.failures).toEqual([]);
		expect(report.level2.passed).toBe(12);
	});

	it("encodes every program case: streamed blocks equal batch blocks, and the decoder accepts them", () => {
		expect(report.encoded.failures).toEqual([]);
		expect(report.encoded.passed).toBe(58);
	});

	it("draws every program case on anvil: the contract accepts each block and returns an SVG", () => {
		expect(report.onchain.failures).toEqual([]);
		expect(report.onchain.passed).toBe(58);
	});
});
