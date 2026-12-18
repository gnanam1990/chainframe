/**
 * pnpm chainframe <command>
 *
 *   demo [--rpc URL] [--no-serve] [--port 5174] [--chunk 24]
 *       Start anvil (1-second blocks), deploy Chainframe, stream the frame program into it one
 *       block per transaction, and serve a page that polls the contract and shows the frame grow.
 *   render <file.oui> [--out dir]   Draw any program on a throwaway anvil; write frame.svg.
 *   encode <file.oui>               Print each cf/1 block (id, kind, size, hex).
 *   prompt                          Print the system prompt for the Chainframe components.
 *
 * Replay is the default and needs no key. GENERATION_MODE=live with THESYS_API_KEY and MODEL_NAME
 * asks a live model instead; its program must pass the guard or a labelled fallback is drawn.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { encodeBlock, type FrameBlock, toHex } from "./bytecode";
import { type Anvil, connectChain, type FrameChain, startAnvil } from "./chain";
import { DEMO_FACTS } from "./facts";
import { compileProgram, createFrameStreamer } from "./framer";
import { type Generated, generate } from "./generate";
import { chainframePrompt } from "./library";

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : fallback;
};
/** A whole-number flag in [1, max]; anything else stops the command before it starts anvil. */
const wholeFlag = (name: string, fallback: number, max: number) => {
	const raw = flag(name, String(fallback))!;
	const n = Number(raw);
	if (!/^\d+$/.test(raw) || n < 1 || n > max)
		throw new Error(
			`--${name} must be a whole number from 1 to ${max}, not "${raw}"`,
		);
	return n;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Chainframe</title>
<style>
body{margin:0;font:14px ui-monospace,Menlo,Consolas,monospace;background:#eceae4;color:#1d1d21}
main{max-width:560px;margin:32px auto;padding:0 16px}
h1{font-size:18px;margin:0 0 4px}
p{margin:4px 0;color:#55535c}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;background:#1d1d21;color:#fff;font-size:12px}
.frame{margin-top:16px;background:#fbfaf7;border:1px solid #cfccc4;border-radius:8px;padding:8px;min-height:80px}
img{display:block;width:100%}img:not([src]){display:none}
</style></head><body><main>
<h1>Chainframe</h1>
<p>An OpenUI Lang program, drawn as SVG by a Solidity contract on a local anvil chain.</p>
<p><span class="badge" id="mode">…</span> <span id="status">connecting…</span></p>
<div class="frame"><img id="frame" alt="The frame as the contract draws it"></div>
<p id="contract"></p>
</main><script>
let last = "";
async function tick(){
  try{
    const s = await (await fetch("/status")).json();
    document.getElementById("mode").textContent = s.mode === "live" ? "live model" : "replay: " + (s.reason || "recorded");
    document.getElementById("status").textContent = s.blocks + " block(s) on chain, " + (s.sealed ? "sealed" : "streaming");
    document.getElementById("contract").textContent = "contract " + s.address + " on chain 31337 (local)";
    const key = s.blocks + ":" + s.sealed;
    if (key !== last){
      last = key;
      const svg = await (await fetch("/frame.svg")).blob();
      const img = document.getElementById("frame");
      if (img.src) URL.revokeObjectURL(img.src);
      img.src = URL.createObjectURL(svg);
    }
  }catch(e){ document.getElementById("status").textContent = "waiting for the demo…"; }
}
setInterval(tick, 700); tick();
</script></body></html>`;

interface Live {
	chain: FrameChain;
	id: bigint;
	gen: Generated;
	sealed: boolean;
}

/** Serves the viewer on 127.0.0.1 only, and only to pages that name it as their host. */
async function serve(
	port: number,
	state: () => Live | null,
): Promise<http.Server> {
	const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	const server = http.createServer(async (req, res) => {
		// Refuse other Host headers, so a DNS-rebinding page cannot read the viewer.
		if (!hosts.has(req.headers.host ?? "")) {
			res.writeHead(403).end();
			return;
		}
		const live = state();
		try {
			if (req.url === "/") {
				res
					.writeHead(200, { "content-type": "text/html; charset=utf-8" })
					.end(PAGE);
			} else if (req.url === "/status" && live) {
				const blocks = Number(await live.chain.blockCount(live.id));
				const body = {
					blocks,
					sealed: live.sealed,
					mode: live.gen.mode,
					reason: live.gen.reason,
					address: live.chain.address,
				};
				res
					.writeHead(200, { "content-type": "application/json" })
					.end(JSON.stringify(body));
			} else if (req.url === "/frame.svg" && live) {
				// The SVG comes straight from the contract's svg() view call.
				res
					.writeHead(200, { "content-type": "image/svg+xml" })
					.end(await live.chain.svg(live.id));
			} else {
				res.writeHead(404).end();
			}
		} catch (e) {
			console.error(`viewer: ${(e as Error).message}`);
			res
				.writeHead(500, { "content-type": "text/plain" })
				.end("the chain call failed");
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => resolve());
	});
	return server;
}

async function appendAll(
	chain: FrameChain,
	id: bigint,
	blocks: FrameBlock[],
	log: object[],
) {
	for (const block of blocks) {
		const bytes = encodeBlock(block);
		const { gasUsed } = await chain.append(id, bytes);
		log.push({
			id: block.id,
			kind: block.kind,
			bytes: bytes.length,
			gas: Number(gasUsed),
		});
		console.log(
			`  + ${block.kind.padEnd(7)} ${block.id.padEnd(12)} ${String(bytes.length).padStart(5)} bytes  ${gasUsed} gas`,
		);
	}
}

async function demo(): Promise<void> {
	const rpc = flag("rpc");
	const noServe = args.includes("--no-serve");
	const port = wholeFlag("port", 5174, 65535);
	const chunk = wholeFlag("chunk", 24, 100_000);
	const out = path.resolve(flag("out", "out/demo")!);
	let anvil: Anvil | undefined;
	if (!rpc) {
		anvil = await startAnvil({ blockTime: noServe ? undefined : 1 });
		console.log(`anvil: ${anvil.url} (chain 31337, local dev accounts only)`);
	}
	let live: Live | null = null;
	let server: http.Server | null = null;
	try {
		if (!noServe) server = await serve(port, () => live);
		const chain = await connectChain(rpc ?? anvil!.url);
		console.log(`contract: ${chain.address}`);
		const gen = await generate({
			question: "How is the release going?",
			facts: DEMO_FACTS,
		});
		console.log(`program: ${gen.mode}${gen.reason ? ` (${gen.reason})` : ""}`);
		const id = await chain.mint();
		live = { chain, id, gen, sealed: false };
		if (server) {
			console.log(`\nopen http://127.0.0.1:${port} to watch frame #${id} grow`);
			await sleep(3000);
		}
		const log: object[] = [];
		const streamer = createFrameStreamer();
		let sent = 0;
		console.log(
			`\nstreaming ${gen.program.length} characters, ${chunk} at a time:`,
		);
		for (let i = 0; i < gen.program.length; i += chunk) {
			const ready = streamer.push(gen.program.slice(i, i + chunk));
			await appendAll(chain, id, ready, log);
			sent += ready.length;
			await sleep(30);
		}
		const { blocks } = streamer.end();
		await appendAll(chain, id, blocks.slice(sent), log);
		await chain.seal(id);
		live.sealed = true;

		const svg = await chain.svg(id);
		const renderGas = Number(await chain.renderGas(id));
		fs.mkdirSync(out, { recursive: true });
		fs.writeFileSync(path.join(out, "frame.svg"), svg);
		fs.writeFileSync(
			path.join(out, "tokenURI.txt"),
			`${await chain.tokenURI(id)}\n`,
		);
		fs.writeFileSync(path.join(out, "program.oui"), gen.program);
		const report = {
			frame: Number(id),
			contract: chain.address,
			mode: gen.mode,
			reason: gen.reason,
			blocks: log,
			renderGas,
		};
		fs.writeFileSync(
			path.join(out, "report.json"),
			`${JSON.stringify(report, null, 2)}\n`,
		);
		console.log(
			`\nsealed frame #${id}: ${log.length} blocks; tokenURI costs ${renderGas} gas to draw`,
		);
		console.log(
			`wrote ${path.relative(process.cwd(), out)}/frame.svg, tokenURI.txt, program.oui, report.json`,
		);
		if (server) {
			console.log(
				`\nstill serving http://127.0.0.1:${port}; press Ctrl+C to stop anvil and exit`,
			);
			await new Promise<void>((resolve) =>
				process.once("SIGINT", () => resolve()),
			);
		}
	} finally {
		server?.close();
		anvil?.stop();
	}
}

async function render(file: string): Promise<void> {
	const out = path.resolve(flag("out", "out/render")!);
	const { blocks } = compileProgram(fs.readFileSync(file, "utf8"));
	const anvil = await startAnvil();
	try {
		const chain = await connectChain(anvil.url);
		const id = await chain.mint();
		await appendAll(chain, id, blocks, []);
		await chain.seal(id);
		fs.mkdirSync(out, { recursive: true });
		fs.writeFileSync(path.join(out, "frame.svg"), await chain.svg(id));
		console.log(
			`wrote ${path.relative(process.cwd(), out)}/frame.svg (${await chain.renderGas(id)} gas to draw)`,
		);
	} finally {
		anvil.stop();
	}
}

function encode(file: string): void {
	for (const block of compileProgram(fs.readFileSync(file, "utf8")).blocks) {
		const bytes = encodeBlock(block);
		console.log(
			`${block.kind} ${block.id} (${bytes.length} bytes)\n  ${toHex(bytes)}`,
		);
	}
}

const [command, file] = args;
const usage =
	"usage: pnpm chainframe demo | render <file.oui> | encode <file.oui> | prompt";
try {
	if (command === "demo") await demo();
	else if (command === "render" && file) await render(file);
	else if (command === "encode" && file) encode(file);
	else if (command === "prompt") console.log(chainframePrompt());
	else {
		console.error(usage);
		process.exitCode = 2;
	}
} catch (e) {
	console.error(`chainframe: ${(e as Error).message}`);
	process.exitCode = 1;
}
