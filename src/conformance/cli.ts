/**
 * pnpm conformance [--no-chain] [--verbose] [--report <file>]
 * Runs the OpenUI 1.0 fixtures: Level 1 and 2, Chainframe's encoder, and (unless --no-chain) every
 * program case drawn by the contract on a fresh local anvil. Exits 1 on any failure.
 */
import fs from "node:fs";
import path from "node:path";
import { type Anvil, connectChain, startAnvil } from "../chain";
import { type LevelResult, runConformance } from "./run";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const useChain = !args.includes("--no-chain");
const reportAt = args.indexOf("--report");

const line = (name: string, r: LevelResult) =>
	`${name.padEnd(44)} ${String(r.passed).padStart(2)}/${r.total}${r.passed === r.total ? "  pass" : "  FAIL"}`;

let anvil: Anvil | undefined;
// The error cases make lang-core log warnings on purpose. Hold them back unless --verbose.
const held: unknown[][] = [];
const original = { log: console.log, warn: console.warn, error: console.error };
let report: Awaited<ReturnType<typeof runConformance>>;
try {
	if (useChain) anvil = await startAnvil();
	const chain = anvil ? await connectChain(anvil.url) : undefined;
	if (!verbose)
		console.log =
			console.warn =
			console.error =
				(...a: unknown[]) => void held.push(a);
	report = await runConformance({ chain });
} finally {
	Object.assign(console, original);
	anvil?.stop();
}
console.log("Chainframe conformance: OpenUI 1.0 fixtures");
console.log(
	`fixtures: ${path.relative(process.cwd(), report.fixtures) || report.fixtures}`,
);
console.log("");
console.log(line("Level 1 (program cases)", report.level1));
console.log(line("Level 2 (interaction cases, on the host)", report.level2));
console.log(line("Encoded (cf/1, stream = batch, decoder ok)", report.encoded));
if (useChain)
	console.log(
		line("On-chain (anvil: accepted and drawn as SVG)", report.onchain),
	);
else
	console.log(
		"On-chain                                     skipped (--no-chain)",
	);
if (held.length)
	console.log(
		`\n(${held.length} runtime messages from the error cases held back; --verbose shows them)`,
	);

const notes = Object.entries(report.cases).filter(([, c]) => c.notes?.length);
if (notes.length) {
	console.log("\nNotes:");
	for (const [id, c] of notes) console.log(`  ${id}: ${c.notes!.join("; ")}`);
}
if (verbose) {
	console.log("\nCases:");
	for (const [id, c] of Object.entries(report.cases))
		console.log(
			`  ${id.padEnd(48)} L1 ${c.level1}${c.level2 ? `  L2 ${c.level2}` : ""}${c.encoded ? `  enc ${c.encoded}` : ""}${c.onchain ? `  chain ${c.onchain}` : ""}`,
		);
}
const failures = [
	...report.level1.failures,
	...report.level2.failures,
	...report.encoded.failures,
	...report.onchain.failures,
];
for (const f of failures)
	console.log(`\nFAIL ${f.id}\n  ${f.diffs.join("\n  ")}`);

if (reportAt >= 0 && args[reportAt + 1]) {
	const file = args[reportAt + 1];
	const { fixtures: _absolute, ...rest } = report;
	fs.writeFileSync(
		file,
		`${JSON.stringify({ fixtures: "vendor/openui-spec/fixtures/1.0", ...rest }, null, 2)}\n`,
	);
	console.log(`\nreport: ${file}`);
}
process.exitCode = failures.length ? 1 : 0;
