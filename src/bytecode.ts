/**
 * cf/1: the compact bytes a Chainframe contract stores and draws.
 *
 * The host parses and evaluates OpenUI Lang with lang-core, then compiles each finished block of
 * the tree into these bytes. The contract only walks them: it never parses OpenUI Lang. Every
 * number is already a string or an integer here, so the chain does no float maths.
 *
 * Block:  CF 01 <kind u8> <id str> [<node>]          kind 0 block, 1 amend, 2 removed (no node)
 * str:    <len u16 big-endian> <UTF-8 bytes>          no bytes below 0x20 and no 0x7F
 * Node (prefix order):
 *   01 STACK    <row u8> <n u8> <node>*n
 *   02 CARD     <title str> <n u8> <node>*n
 *   03 TEXT     <heading u8> <str>
 *   04 TAG      <color u8: 0 gray, 1 green, 2 red> <str>
 *   05 METRIC   <label str> <value str>
 *   06 BUTTON   <primary u8> <label str>                   drawn, never runs anything
 *   07 TABLE    <cols u8> <rows u8> <header str>*cols <cell str>*(rows*cols)
 *   08 PROGRESS <label str> <pct u8 0..100>
 *   09 BARS     <title str> <n u8> (<label str> <value u32>)*n
 *   0A DIVIDER
 *   0B FORM     <name str> <n u8> <node>*n                 a frame around host-only fields
 *   0C HOSTONLY <component str> <label str>                a field only the host can run
 *   0D RAW      <str>                                      a bare value among children
 *
 * contracts/src/Chainframe.sol validates the same rules on append. Keep both in step.
 */

export const MAGIC = 0xcf;
export const VERSION = 1;
export const BLOCK_KIND = { block: 0, amend: 1, removed: 2 } as const;
export const OP = {
	stack: 0x01,
	card: 0x02,
	text: 0x03,
	tag: 0x04,
	metric: 0x05,
	button: 0x06,
	table: 0x07,
	progress: 0x08,
	bars: 0x09,
	divider: 0x0a,
	form: 0x0b,
	hostonly: 0x0c,
	raw: 0x0d,
} as const;

export const LIMITS = {
	/** Bytes of one string, after UTF-8 encoding. */
	maxString: 512,
	/** Nesting levels of nodes in one block (the block's own node is level 1). */
	maxDepth: 8,
	/** Children of one node, columns, rows, bars. */
	maxChildren: 64,
	maxColumns: 8,
	maxRows: 32,
	maxBars: 16,
	/** Bytes of one block. */
	maxBlock: 8192,
	/** Per frame, so the worst frame the contract accepts still draws in one view call. */
	maxBlocks: 64,
	maxFrameNodes: 1024,
	maxFrameBytes: 24576,
} as const;

export const TAG_COLORS = ["gray", "green", "red"] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export type FrameNode =
	| { t: "stack"; row: boolean; kids: FrameNode[] }
	| { t: "card"; title: string; kids: FrameNode[] }
	| { t: "text"; heading: boolean; text: string }
	| { t: "tag"; color: TagColor; text: string }
	| { t: "metric"; label: string; value: string }
	| { t: "button"; primary: boolean; label: string }
	| { t: "table"; cols: string[]; rows: string[][] }
	| { t: "progress"; label: string; pct: number }
	| { t: "bars"; title: string; items: { label: string; value: number }[] }
	| { t: "divider" }
	| { t: "form"; name: string; kids: FrameNode[] }
	| { t: "hostonly"; component: string; label: string }
	| { t: "raw"; text: string };

export type FrameBlock =
	| { kind: "block" | "amend"; id: string; node: FrameNode }
	| { kind: "removed"; id: string; node?: undefined };

const encoder = new TextEncoder();
const ELLIPSIS = encoder.encode("…");

/** Control characters and U+FFFE/U+FFFF are not valid in SVG text; they become spaces. */
const clean = (text: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what this replaces
	text.replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g, " ");

/** A UTF-8 string with its u16 length, cut at a character boundary with "…" when too long. */
export function encodeString(text: string): Uint8Array {
	let bytes = encoder.encode(clean(text));
	if (bytes.length > LIMITS.maxString) {
		let end = LIMITS.maxString - ELLIPSIS.length;
		while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; // never split a multi-byte character
		const cut = new Uint8Array(end + ELLIPSIS.length);
		cut.set(bytes.subarray(0, end));
		cut.set(ELLIPSIS, end);
		bytes = cut;
	}
	const out = new Uint8Array(2 + bytes.length);
	out[0] = bytes.length >> 8;
	out[1] = bytes.length & 0xff;
	out.set(bytes, 2);
	return out;
}

class Writer {
	private parts: number[] = [];
	u8(n: number) {
		this.parts.push(n & 0xff);
	}
	u32(n: number) {
		this.parts.push(
			(n >>> 24) & 0xff,
			(n >>> 16) & 0xff,
			(n >>> 8) & 0xff,
			n & 0xff,
		);
	}
	str(text: string) {
		for (const b of encodeString(text)) this.parts.push(b);
	}
	bytes() {
		return Uint8Array.from(this.parts);
	}
}

function count(n: number, max: number, what: string): number {
	if (n > max)
		throw new Error(`cf/1: ${what} ${n} is over the limit of ${max}`);
	return n;
}

function writeNode(w: Writer, node: FrameNode, depth: number): void {
	if (depth > LIMITS.maxDepth)
		throw new Error(
			`cf/1: depth ${depth} is over the limit of ${LIMITS.maxDepth}`,
		);
	const kids = (list: FrameNode[]) => {
		w.u8(count(list.length, LIMITS.maxChildren, "children"));
		for (const k of list) writeNode(w, k, depth + 1);
	};
	w.u8(OP[node.t]);
	switch (node.t) {
		case "stack":
			w.u8(node.row ? 1 : 0);
			kids(node.kids);
			return;
		case "card":
			w.str(node.title);
			kids(node.kids);
			return;
		case "text":
			w.u8(node.heading ? 1 : 0);
			w.str(node.text);
			return;
		case "tag":
			w.u8(TAG_COLORS.indexOf(node.color));
			w.str(node.text);
			return;
		case "metric":
			w.str(node.label);
			w.str(node.value);
			return;
		case "button":
			w.u8(node.primary ? 1 : 0);
			w.str(node.label);
			return;
		case "table": {
			w.u8(count(node.cols.length, LIMITS.maxColumns, "columns"));
			w.u8(count(node.rows.length, LIMITS.maxRows, "rows"));
			for (const c of node.cols) w.str(c);
			for (const row of node.rows)
				for (let i = 0; i < node.cols.length; i++) w.str(row[i] ?? "");
			return;
		}
		case "progress":
			w.str(node.label);
			w.u8(Math.max(0, Math.min(100, Math.round(node.pct))));
			return;
		case "bars":
			w.str(node.title);
			w.u8(count(node.items.length, LIMITS.maxBars, "bars"));
			for (const it of node.items) {
				w.str(it.label);
				w.u32(Math.max(0, Math.min(0xffffffff, Math.round(it.value))));
			}
			return;
		case "divider":
			return;
		case "form":
			w.str(node.name);
			kids(node.kids);
			return;
		case "hostonly":
			w.str(node.component);
			w.str(node.label);
			return;
		case "raw":
			w.str(node.text);
			return;
	}
}

/** Nodes in a tree, counted as the contract counts them against a frame's node budget. */
export function nodeCount(node: FrameNode): number {
	if (node.t === "stack" || node.t === "card" || node.t === "form")
		return node.kids.reduce((n, k) => n + nodeCount(k), 1);
	return 1;
}

export function encodeBlock(block: FrameBlock): Uint8Array {
	const w = new Writer();
	w.u8(MAGIC);
	w.u8(VERSION);
	w.u8(BLOCK_KIND[block.kind]);
	w.str(block.id);
	if (block.kind !== "removed") writeNode(w, block.node, 1);
	const bytes = w.bytes();
	if (bytes.length > LIMITS.maxBlock)
		throw new Error(
			`cf/1: block "${block.id}" size ${bytes.length} is over the limit of ${LIMITS.maxBlock}`,
		);
	return bytes;
}

// ─── Reference decoder: the same checks the contract makes on append ───

const utf8 = new TextDecoder("utf-8", { fatal: true });

class Reader {
	at = 0;
	constructor(private readonly b: Uint8Array) {}
	private need(n: number) {
		if (this.at + n > this.b.length)
			throw new Error(`cf/1: truncated at byte ${this.at}`);
	}
	u8() {
		this.need(1);
		return this.b[this.at++];
	}
	u16() {
		return (this.u8() << 8) | this.u8();
	}
	u32() {
		return (
			((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>>
			0
		);
	}
	str() {
		const len = this.u16();
		if (len > LIMITS.maxString)
			throw new Error(
				`cf/1: string over ${LIMITS.maxString} bytes at byte ${this.at}`,
			);
		this.need(len);
		const bytes = this.b.subarray(this.at, this.at + len);
		const bad = bytes.findIndex((x) => x < 0x20 || x === 0x7f);
		if (bad !== -1)
			throw new Error(
				`cf/1: control byte in a string at byte ${this.at + bad}`,
			);
		this.at += len;
		const text = utf8.decode(bytes);
		if (/[\ufffe\uffff]/.test(text))
			throw new Error(
				`cf/1: U+FFFE or U+FFFF in a string before byte ${this.at}`,
			);
		return text;
	}
	done() {
		return this.at === this.b.length;
	}
}

function readNode(r: Reader, depth: number): FrameNode {
	const start = r.at;
	if (depth > LIMITS.maxDepth)
		throw new Error(`cf/1: depth over ${LIMITS.maxDepth} at byte ${start}`);
	const op = r.u8();
	const kids = () => {
		const n = r.u8();
		if (n > LIMITS.maxChildren)
			throw new Error(`cf/1: too many children at byte ${start}`);
		return Array.from({ length: n }, () => readNode(r, depth + 1));
	};
	switch (op) {
		case OP.stack: {
			const row = r.u8() === 1;
			return { t: "stack", row, kids: kids() };
		}
		case OP.card: {
			const title = r.str();
			return { t: "card", title, kids: kids() };
		}
		case OP.text: {
			const heading = r.u8() === 1;
			return { t: "text", heading, text: r.str() };
		}
		case OP.tag: {
			const c = r.u8();
			if (c >= TAG_COLORS.length)
				throw new Error(`cf/1: bad tag color at byte ${start}`);
			return { t: "tag", color: TAG_COLORS[c], text: r.str() };
		}
		case OP.metric: {
			const label = r.str();
			return { t: "metric", label, value: r.str() };
		}
		case OP.button: {
			const primary = r.u8() === 1;
			return { t: "button", primary, label: r.str() };
		}
		case OP.table: {
			const nc = r.u8();
			const nr = r.u8();
			if (nc > LIMITS.maxColumns || nr > LIMITS.maxRows)
				throw new Error(`cf/1: table too big at byte ${start}`);
			const cols = Array.from({ length: nc }, () => r.str());
			const rows = Array.from({ length: nr }, () =>
				Array.from({ length: nc }, () => r.str()),
			);
			return { t: "table", cols, rows };
		}
		case OP.progress: {
			const label = r.str();
			const pct = r.u8();
			if (pct > 100)
				throw new Error(`cf/1: progress over 100 at byte ${start}`);
			return { t: "progress", label, pct };
		}
		case OP.bars: {
			const title = r.str();
			const n = r.u8();
			if (n > LIMITS.maxBars)
				throw new Error(`cf/1: too many bars at byte ${start}`);
			const items = Array.from({ length: n }, () => {
				const label = r.str();
				return { label, value: r.u32() };
			});
			return { t: "bars", title, items };
		}
		case OP.divider:
			return { t: "divider" };
		case OP.form: {
			const name = r.str();
			return { t: "form", name, kids: kids() };
		}
		case OP.hostonly: {
			const component = r.str();
			return { t: "hostonly", component, label: r.str() };
		}
		case OP.raw:
			return { t: "raw", text: r.str() };
		default:
			throw new Error(
				`cf/1: unknown opcode 0x${op.toString(16)} at byte ${start}`,
			);
	}
}

/** Decode and validate one block. Throws on anything the contract would refuse. */
export function decodeBlock(bytes: Uint8Array): FrameBlock {
	if (bytes.length > LIMITS.maxBlock)
		throw new Error(`cf/1: block size over ${LIMITS.maxBlock}`);
	const r = new Reader(bytes);
	if (r.u8() !== MAGIC) throw new Error("cf/1: bad magic");
	if (r.u8() !== VERSION) throw new Error("cf/1: unknown version");
	const kindByte = r.u8();
	const kind = (["block", "amend", "removed"] as const)[kindByte];
	if (!kind) throw new Error(`cf/1: unknown block kind ${kindByte}`);
	const id = r.str();
	const block: FrameBlock =
		kind === "removed" ? { kind, id } : { kind, id, node: readNode(r, 1) };
	if (!r.done()) throw new Error(`cf/1: trailing bytes after byte ${r.at}`);
	return block;
}

export const toHex = (bytes: Uint8Array): `0x${string}` =>
	`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
