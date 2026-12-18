/**
 * The local chain: start anvil, deploy Chainframe, and append blocks to frames.
 *
 * Local only, by design. The client refuses any RPC that is not on this machine or not chain id
 * 31337, and it holds no private key: transactions are signed by anvil's own unlocked dev
 * accounts (eth_sendTransaction). Nothing here can reach a testnet or mainnet.
 */
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Abi,
	type Address,
	createPublicClient,
	createWalletClient,
	defineChain,
	type Hex,
	http,
	parseEventLogs,
} from "viem";
import { encodeBlock, type FrameBlock, toHex } from "./bytecode";

export const ANVIL_CHAIN_ID = 31337;
const here = path.dirname(fileURLToPath(import.meta.url));
export const ARTIFACT = path.resolve(
	here,
	"../contracts/out/Chainframe.sol/Chainframe.json",
);

/** True for an RPC URL on this machine. */
export function isLocalRpc(url: string): boolean {
	const { hostname } = new URL(url);
	return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
}

function anvilBinary(): string {
	const exe = process.platform === "win32" ? "anvil.exe" : "anvil";
	const home = path.join(os.homedir(), ".foundry", "bin", exe);
	return fs.existsSync(home) ? home : "anvil";
}

export interface Anvil {
	url: string;
	stop(): void;
}

/** Start a fresh anvil on a free port. `blockTime` in seconds; omit for one block per transaction. */
export async function startAnvil(
	options: { port?: number; blockTime?: number } = {},
): Promise<Anvil> {
	const port = options.port ?? 18545 + Math.floor(Math.random() * 1000);
	const args = [
		"--port",
		String(port),
		"--host",
		"127.0.0.1",
		"--silent",
		"--chain-id",
		String(ANVIL_CHAIN_ID),
	];
	if (options.blockTime) args.push("--block-time", String(options.blockTime));
	const child: ChildProcess = spawn(anvilBinary(), args, { stdio: "ignore" });
	const url = `http://127.0.0.1:${port}`;
	const stop = () => {
		if (!child.killed) child.kill();
	};
	const started = Date.now();
	let failure: Error | null = null;
	child.once("error", (e) => {
		failure = e;
	});
	while (Date.now() - started < 15_000) {
		if (failure)
			throw new Error(
				`could not start anvil (install Foundry): ${(failure as Error).message}`,
			);
		try {
			const res = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "eth_chainId",
					params: [],
				}),
			});
			if (res.ok) return { url, stop };
		} catch {
			// not listening yet
		}
		await new Promise((r) => setTimeout(r, 150));
	}
	stop();
	throw new Error("anvil did not start within 15 s");
}

export function loadArtifact(): { abi: Abi; bytecode: Hex } {
	if (!fs.existsSync(ARTIFACT))
		throw new Error("contract not built: run `pnpm build:contracts`");
	const json = JSON.parse(fs.readFileSync(ARTIFACT, "utf8")) as {
		abi: Abi;
		bytecode: { object: Hex };
	};
	return { abi: json.abi, bytecode: json.bytecode.object };
}

export interface FrameChain {
	rpc: string;
	address: Address;
	account: Address;
	mint(): Promise<bigint>;
	append(
		id: bigint,
		block: FrameBlock | Uint8Array,
	): Promise<{ gasUsed: bigint }>;
	seal(id: bigint): Promise<void>;
	svg(id: bigint): Promise<string>;
	tokenURI(id: bigint): Promise<string>;
	blockCount(id: bigint): Promise<bigint>;
	/** Gas an eth_call of tokenURI would use. */
	renderGas(id: bigint): Promise<bigint>;
}

/** Connect to a local anvil and deploy Chainframe (or attach to `address`). */
export async function connectChain(
	rpc: string,
	options: { address?: Address } = {},
): Promise<FrameChain> {
	if (!isLocalRpc(rpc))
		throw new Error(
			`refusing a non-local RPC (${new URL(rpc).host}): Chainframe runs on local anvil only`,
		);
	const chain = defineChain({
		id: ANVIL_CHAIN_ID,
		name: "anvil",
		nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
		rpcUrls: { default: { http: [rpc] } },
	});
	const transport = http(rpc);
	const pub = createPublicClient({ chain, transport });
	const id = await pub.getChainId();
	if (id !== ANVIL_CHAIN_ID)
		throw new Error(
			`refusing chain id ${id}: Chainframe runs on local anvil (31337) only`,
		);
	// anvil's first unlocked dev account signs; no key leaves anvil.
	const [account] = (await pub.request({
		method: "eth_accounts",
	} as never)) as Address[];
	if (!account)
		throw new Error(
			"the local node has no unlocked dev accounts: start it with anvil's defaults",
		);
	const wallet = createWalletClient({ chain, transport, account });
	const { abi, bytecode } = loadArtifact();

	let address = options.address;
	if (!address) {
		const hash = await wallet.deployContract({ abi, bytecode, account, chain });
		const receipt = await pub.waitForTransactionReceipt({ hash });
		if (!receipt.contractAddress) throw new Error("deploy failed");
		address = receipt.contractAddress;
	}
	const at = address;

	const write = async (functionName: string, args: unknown[]) => {
		const { request } = await pub.simulateContract({
			address: at,
			abi,
			functionName,
			args,
			account,
		});
		const hash = await wallet.writeContract(request);
		const receipt = await pub.waitForTransactionReceipt({ hash });
		if (receipt.status !== "success")
			throw new Error(`${functionName} reverted`);
		return receipt;
	};
	const read = <T>(functionName: string, args: unknown[]) =>
		pub.readContract({ address: at, abi, functionName, args }) as Promise<T>;

	return {
		rpc,
		address: at,
		account,
		async mint() {
			const receipt = await write("mint", []);
			const [log] = parseEventLogs({
				abi,
				logs: receipt.logs,
				eventName: "Minted",
			}) as unknown as {
				args: { id: bigint };
			}[];
			return log.args.id;
		},
		async append(frame, block) {
			const bytes = block instanceof Uint8Array ? block : encodeBlock(block);
			const receipt = await write("append", [frame, toHex(bytes)]);
			return { gasUsed: receipt.gasUsed };
		},
		async seal(frame) {
			await write("seal", [frame]);
		},
		svg: (frame) => read<string>("svg", [frame]),
		tokenURI: (frame) => read<string>("tokenURI", [frame]),
		blockCount: (frame) => read<bigint>("blockCount", [frame]),
		renderGas: (frame) =>
			pub.estimateContractGas({
				address: at,
				abi,
				functionName: "tokenURI",
				args: [frame],
				account,
			}),
	};
}
