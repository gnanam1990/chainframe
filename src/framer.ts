/**
 * The streaming frame compiler: OpenUI Lang text in, cf/1 blocks out, one per transaction.
 *
 * A chain is append-only, like Inkback's paper: a block goes on chain only when its statement and
 * everything it references have fully arrived, and only after every block above it. If a
 * statement that is already on chain is redefined later, the end of the stream appends an
 * amendment (or a removal) instead of pretending the chain changed. The gate is ported from
 * Inkback's printer (gnanam1990/inkback, MIT, same author).
 */
import { createHash } from "node:crypto";
import {
	type ElementNode,
	isElementNode,
	type Library,
} from "@openuidev/lang-core";
import {
	encodeBlock,
	type FrameBlock,
	type FrameNode,
	LIMITS,
	nodeCount,
	toHex,
} from "./bytecode";
import { blockChildren, blockId, compileValue } from "./compile";
import { chainframeLibrary } from "./library";
import { createFrameSession } from "./session";
import { statementStatus } from "./statements";

export interface FramerOptions {
	library?: Library<any, any>;
}

export interface FrameStreamer {
	/** Add streamed program text. Returns the blocks this chunk made ready, in order. */
	push(chunk: string): FrameBlock[];
	/** The stream ended: the rest of the blocks, then any amendments. `blocks` holds them all. */
	end(): { blocks: FrameBlock[]; amended: string[]; program: string };
}

/** True when the parser has not received every token of some node in the subtree. */
function hasPartial(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(hasPartial);
	if (!isElementNode(value)) return false;
	return value.partial || Object.values(value.props).some(hasPartial);
}

const childId = (child: unknown, index: number) =>
	isElementNode(child) ? blockId(child) : `#${index}`;
const fingerprint = (b: FrameBlock) =>
	createHash("sha1")
		.update(toHex(encodeBlock(b)))
		.digest("hex");

/** Compile a block's node; a block too big for one transaction becomes a labelled stand-in. */
function blockOf(
	kind: "block" | "amend",
	id: string,
	child: unknown,
): FrameBlock {
	const node = compileValue(child);
	const block: FrameBlock = { kind, id, node };
	try {
		encodeBlock(block);
		return block;
	} catch {
		const name = isElementNode(child) ? child.typeName : "value";
		const stand: FrameNode = {
			t: "hostonly",
			component: name,
			label: `over ${LIMITS.maxBlock} bytes, not drawn`,
		};
		return { kind, id, node: stand };
	}
}

/** Ends a frame that reached the contract's budgets; everything after it is not sent. */
const FULL: FrameBlock = {
	kind: "block",
	id: "frame-full",
	node: {
		t: "hostonly",
		component: "Frame",
		label: "frame full: the rest of the program is not drawn on chain",
	},
};
const SKIPPED = "skipped";

interface Cost {
	blocks: number;
	nodes: number;
	bytes: number;
}

const costOf = (b: FrameBlock): Cost => ({
	blocks: 1,
	nodes: b.node ? nodeCount(b.node) : 0,
	bytes: encodeBlock(b).length,
});
const RESERVE = costOf(FULL);
const within = (used: Cost, add: Cost, keep: Cost) =>
	used.blocks + add.blocks + keep.blocks <= LIMITS.maxBlocks &&
	used.nodes + add.nodes + keep.nodes <= LIMITS.maxFrameNodes &&
	used.bytes + add.bytes + keep.bytes <= LIMITS.maxFrameBytes;

export function createFrameStreamer(
	options: FramerOptions = {},
): FrameStreamer {
	const library = options.library ?? chainframeLibrary;
	const session = createFrameSession({ library });
	const blocks: FrameBlock[] = [];
	const sent = new Map<string, string>();
	const amended: string[] = [];
	let text = "";
	let used: Cost = { blocks: 0, nodes: 0, bytes: 0 };
	let full = false;

	/** Queue a block for the chain, inside the frame budgets. Null once the frame is full. */
	function send(block: FrameBlock): FrameBlock | null {
		if (full) {
			sent.set(block.id, SKIPPED);
			return null;
		}
		const cost = costOf(block);
		if (!within(used, cost, RESERVE)) {
			full = true;
			sent.set(block.id, SKIPPED);
			blocks.push(FULL);
			return FULL;
		}
		used = {
			blocks: used.blocks + cost.blocks,
			nodes: used.nodes + cost.nodes,
			bytes: used.bytes + cost.bytes,
		};
		blocks.push(block);
		if (block.kind !== "removed")
			sent.set(block.id, fingerprint({ ...block, kind: "block" }));
		return block;
	}

	/** Send, in order, every block that is ready; stop at the first one that is not. */
	function sendReady(streaming: boolean): FrameBlock[] {
		const root = session.update(text, streaming).root;
		if (!root) return [];
		const status = statementStatus(text, { streaming });
		const rootId = root.statementId ?? "root";
		// lang-core drops a reference that is not defined yet, so the tree alone cannot show a gap
		// above a block. The root statement's own reference order can.
		const order = status.references(rootId);
		const above = (id: string) =>
			order.slice(0, Math.max(0, order.indexOf(id)));
		const ready = (child: unknown): boolean => {
			if (!streaming) return true;
			if (hasPartial(child)) return false;
			const own = isElementNode(child) ? child.statementId : undefined;
			if (!own || !order.includes(own)) return status.isResolved(rootId);
			return (
				status.isResolved(own) && above(own).every((r) => status.isResolved(r))
			);
		};
		const out: FrameBlock[] = [];
		const children = blockChildren(root);
		for (let i = 0; i < children.length; i++) {
			const child = children[i];
			const id = childId(child, i);
			if (sent.has(id)) continue;
			if (!ready(child)) break;
			const block = send(blockOf("block", id, child));
			if (block) out.push(block);
		}
		return out;
	}

	/** Amend blocks whose statement changed after they went on chain; mark removed ones. */
	function amend(root: ElementNode | null): void {
		const finals = new Map(
			blockChildren(root).map((c, i) => [childId(c, i), c] as const),
		);
		for (const [id, print] of [...sent]) {
			if (print === SKIPPED || full) continue;
			const node = finals.get(id);
			if (node === undefined) {
				if (send({ kind: "removed", id })) amended.push(id);
				sent.delete(id);
				continue;
			}
			const next = blockOf("amend", id, node);
			if (fingerprint({ ...next, kind: "block" } as FrameBlock) === print)
				continue;
			if (send(next) !== FULL) amended.push(id);
		}
	}

	return {
		push(chunk) {
			text += chunk;
			return sendReady(true);
		},
		end() {
			sendReady(false);
			amend(session.tree()?.root ?? null);
			session.unmount();
			return { blocks, amended, program: text };
		},
	};
}

/** Compile a whole program at once. Gives the same blocks as streaming it in any chunks. */
export function compileProgram(text: string, options: FramerOptions = {}) {
	const streamer = createFrameStreamer(options);
	streamer.push(text);
	return streamer.end();
}
