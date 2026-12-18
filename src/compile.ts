/**
 * Evaluated OpenUI tree -> FrameNode, the shape cf/1 encodes.
 *
 * lang-core has already parsed and evaluated the program, so every prop here is a plain value.
 * This step only picks the opcode, turns numbers into text the chain can draw as-is, and keeps
 * within the limits the contract checks. Components the chain cannot run (forms, inputs, selects,
 * or anything not in the library) become labelled host-only boxes, never silent gaps.
 */
import {
	type ElementNode,
	isElementNode,
	isReactiveAssign,
} from "@openuidev/lang-core";
import { type FrameNode, LIMITS, TAG_COLORS, type TagColor } from "./bytecode";

type Props = Record<string, unknown>;

export function blockId(node: ElementNode): string {
	return node.statementId ?? node.componentId ?? node.typeName;
}

/** The blocks of a frame, one transaction each: the root's children for a column Stack, else the root. */
export function blockChildren(root: ElementNode | null): unknown[] {
	if (!root) return [];
	const p = root.props as Props;
	if (
		root.typeName === "Stack" &&
		p.direction !== "row" &&
		Array.isArray(p.children)
	)
		return p.children;
	return [root];
}

/** A value as the text the chain draws. Numbers use JavaScript's shortest round-trip form. */
export function formatValue(v: unknown): string {
	if (v == null) return "";
	if (typeof v === "string") return v;
	if (typeof v === "number" || typeof v === "boolean") return String(v);
	if (Array.isArray(v)) return v.map(formatValue).join(", ");
	if (isReactiveAssign(v))
		return `$${String((v as { target?: unknown }).target ?? "")}`;
	return JSON.stringify(v);
}

const str = (v: unknown) => formatValue(v);
const num = (v: unknown) =>
	typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0;

function kidsOf(value: unknown, depth: number): FrameNode[] {
	const list = (
		Array.isArray(value) ? value : value == null ? [] : [value]
	).flatMap((v) => (Array.isArray(v) ? v : [v]));
	const nodes = list
		.filter((v) => v != null)
		.map((v) => compileValue(v, depth));
	if (nodes.length <= LIMITS.maxChildren) return nodes;
	const kept = nodes.slice(0, LIMITS.maxChildren - 1);
	return [
		...kept,
		{ t: "raw", text: `+${nodes.length - kept.length} more not drawn` },
	];
}

function hostField(component: string, p: Props): FrameNode {
	const name = str(p.name);
	const value = p.value;
	const shown =
		isReactiveAssign(value) || (typeof value === "string" && value !== "")
			? `${name} = ${formatValue(value)}`
			: p.placeholder
				? `${name} (${str(p.placeholder)})`
				: name;
	return { t: "hostonly", component, label: shown };
}

function table(columns: unknown[]): FrameNode {
	const cols = columns.filter(isElementNode).slice(0, LIMITS.maxColumns);
	const data = cols.map((c) => {
		const d = (c.props as Props).data;
		return Array.isArray(d) ? d : [];
	});
	const rows = Math.min(
		LIMITS.maxRows,
		Math.max(0, ...data.map((d) => d.length)),
	);
	return {
		t: "table",
		cols: cols.map((c) => str((c.props as Props).label)),
		rows: Array.from({ length: rows }, (_, r) => data.map((d) => str(d[r]))),
	};
}

/** Compile one evaluated value. `depth` is the node's nesting level within its block (1 = top). */
export function compileValue(value: unknown, depth = 1): FrameNode {
	if (!isElementNode(value)) return { t: "raw", text: formatValue(value) };
	if (depth >= LIMITS.maxDepth && value.typeName !== "Text") {
		return {
			t: "hostonly",
			component: value.typeName,
			label: "nested too deep to draw",
		};
	}
	const p = value.props as Props;
	const next = depth + 1;
	switch (value.typeName) {
		case "Stack":
			return {
				t: "stack",
				row: p.direction === "row",
				kids: kidsOf(p.children, next),
			};
		case "Card":
			return { t: "card", title: str(p.title), kids: kidsOf(p.children, next) };
		case "Text":
			return { t: "text", heading: p.variant === "heading", text: str(p.text) };
		case "Tag": {
			const color = (TAG_COLORS as readonly string[]).includes(
				p.color as string,
			)
				? (p.color as TagColor)
				: "gray";
			return { t: "tag", color, text: str(p.text) };
		}
		case "Metric":
			return { t: "metric", label: str(p.label), value: str(p.value) };
		case "Button":
			return {
				t: "button",
				primary: p.variant !== "secondary",
				label: str(p.label),
			};
		case "Table":
			return table(Array.isArray(p.columns) ? p.columns : []);
		case "Col":
			return table([value]);
		case "ProgressBar": {
			const max = p.max == null ? 100 : num(p.max);
			const pct = max > 0 ? (num(p.value) / max) * 100 : 0;
			return {
				t: "progress",
				label: str(p.label),
				pct: Math.max(0, Math.min(100, Math.round(pct))),
			};
		}
		case "BarChart": {
			const labels = Array.isArray(p.labels) ? p.labels : [];
			const values = Array.isArray(p.values) ? p.values : [];
			const n = Math.min(
				LIMITS.maxBars,
				Math.max(labels.length, values.length),
			);
			const items = Array.from({ length: n }, (_, i) => ({
				label: str(labels[i]),
				value: Math.max(0, num(values[i])),
			}));
			return { t: "bars", title: str(p.title), items };
		}
		case "Divider":
			return { t: "divider" };
		case "Form":
			return { t: "form", name: str(p.name), kids: kidsOf(p.children, next) };
		case "Input":
			return hostField("Input", p);
		case "Select":
			return hostField("Select", p);
		case "SelectItem":
			return { t: "raw", text: str(p.label ?? p.value) };
		default:
			return {
				t: "hostonly",
				component: value.typeName,
				label: "not drawn on chain",
			};
	}
}
