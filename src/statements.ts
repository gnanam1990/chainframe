// Copied from Inkback (gnanam1990/inkback, MIT), same author.
import { split, tokenize } from "@openuidev/lang-core";

/**
 * Which statements of a (possibly still streaming) program are complete and fully resolved.
 *
 * A chain is append-only, so Chainframe appends a block only when every statement it depends on has
 * arrived in full. It reuses lang-core's tokenizer and statement splitter, so statement
 * boundaries (brackets, multi-line ternaries, comments, fences) match the parser exactly.
 */
export interface StatementStatus {
	/** Statement names in source order (a name defined twice appears twice). */
	ids: string[];
	/** The statement has fully arrived: it is not the last one of an open stream. */
	isComplete(id: string): boolean;
	/** Complete, and every statement it references is resolved too. */
	isResolved(id: string): boolean;
	/** Names of value statements the latest definition of `id` refers to. */
	references(id: string): string[];
}

type Token = { t: number; v?: string | number };

// Token kinds, read from lang-core's own lexer so they follow its numbering.
const kind = (src: string, i = 0) => (tokenize(src) as Token[])[i].t;
const IDENT = kind("a");
const STATE = kind("$a");
const DOT = kind("a.b", 1);
const COLON = kind("a ? b : c", 3);
const LBRACE = kind("{");
const COMMA = kind("a, b", 1);

/**
 * Names that point at another statement: identifiers that are not member fields or object keys,
 * and $variables (their declaration sets the default a block shows).
 */
function referencesOf(tokens: Token[]): string[] {
	const refs = new Set<string>();
	tokens.forEach((tok, i) => {
		if (tok.t === STATE) {
			refs.add(String(tok.v));
			return;
		}
		if (tok.t !== IDENT) return;
		const prev = tokens[i - 1]?.t;
		const next = tokens[i + 1]?.t;
		if (prev === DOT) return; // q.rows: "rows" is a field
		if (next === COLON && (prev === LBRACE || prev === COMMA)) return; // {key: ...}
		refs.add(String(tok.v));
	});
	return [...refs];
}

export function statementStatus(
	text: string,
	options: { streaming: boolean },
): StatementStatus {
	const stmts = split(tokenize(text) as never) as {
		id: string;
		tokens: Token[];
	}[];
	const ids = stmts.map((s) => s.id);
	const lastIndex = new Map<string, number>();
	for (const [i, s] of stmts.entries()) lastIndex.set(s.id, i);
	const openIndex = options.streaming ? stmts.length - 1 : -1;

	const references = (id: string): string[] => {
		const i = lastIndex.get(id);
		return i === undefined ? [] : referencesOf(stmts[i].tokens);
	};
	const isComplete = (id: string): boolean => {
		const i = lastIndex.get(id);
		return i !== undefined && i !== openIndex;
	};

	const memo = new Map<string, boolean>();
	const visiting = new Set<string>();
	const isResolved = (id: string): boolean => {
		if (memo.has(id)) return memo.get(id)!;
		if (visiting.has(id)) return true; // a cycle: the evaluator reports it, appending need not wait
		if (!isComplete(id)) return false;
		visiting.add(id);
		// A name with no statement is unresolved while the stream is open; at the end it is dropped.
		const ok = references(id).every((r) =>
			lastIndex.has(r) ? isResolved(r) : !options.streaming,
		);
		visiting.delete(id);
		memo.set(id, ok);
		return ok;
	};

	return { ids, isComplete, isResolved, references };
}
