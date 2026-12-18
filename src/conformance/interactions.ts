// Copied from Inkback (gnanam1990/inkback, MIT), same author.
/**
 * Level 2 (interaction) cases: mount the program in a host session (lang-core's renderer runtime),
 * replay the clicks and typing, then compare host events, state and tool calls with
 * interactions.json. The chain is a static picture, so interaction runs on the host only: on chain
 * a Button is drawn but inert, and inputs are drawn as host-only boxes.
 */
import { isDeepStrictEqual } from "node:util";
import type { ActionEvent } from "@openuidev/lang-core";
import { applyInteraction, settle, type Interaction } from "../interact";
import { createFrameSession } from "../session";
import { fixtureLibrary, type FixtureCase } from "./fixtures";

type Dict = Record<string, unknown>;
const json = (v: unknown) =>
	v === undefined ? null : JSON.parse(JSON.stringify(v));
const same = (a: unknown, b: unknown) => isDeepStrictEqual(json(a), json(b));
const str = JSON.stringify;

const library = fixtureLibrary();

export async function runInteractionCase(c: FixtureCase): Promise<string[]> {
	const program = c.files["input.oui"];
	const { interactions: steps, expected } = JSON.parse(
		c.files["interactions.json"],
	) as {
		interactions: Interaction[];
		expected: Dict;
	};
	const events: Dict[] = [];
	const toolCalls: Dict[] = [];
	const session = createFrameSession({
		library,
		onAction: (e: ActionEvent) => events.push(e as unknown as Dict),
	});
	const setTool = (name: string, result: unknown) =>
		session.setTool(name, async (args) => {
			toolCalls.push({ tool: name, args: json(args) });
			return json(result);
		});

	const diffs: string[] = [];
	try {
		// Tool steps before the first user step apply before the program mounts.
		let i = 0;
		for (; i < steps.length && "tool" in steps[i]; i++) {
			const s = steps[i] as { tool: string; result: unknown };
			setTool(s.tool, s.result);
		}
		session.update(program, false);
		await settle(session);

		for (; i < steps.length; i++) {
			const s = steps[i];
			if ("tool" in s) {
				setTool(s.tool, s.result);
				continue;
			}
			const error = await applyInteraction(session, s);
			if (error) {
				diffs.push(`step ${i}: ${error}`);
				break;
			}
		}

		// Each expected event is compared on the keys it lists; null means absent or null.
		const want = (expected.events as Dict[]) ?? [];
		const eventsOk =
			want.length === events.length &&
			want.every((w, k) =>
				Object.entries(w).every(([key, v]) => same(v, events[k][key])),
			);
		if (!eventsOk)
			diffs.push(`events: expected ${str(want)}, got ${str(json(events))}`);
		for (const [key, v] of Object.entries((expected.state as Dict) ?? {})) {
			const got = session.view()!.store.get(key);
			if (!same(v, got))
				diffs.push(`state ${key}: expected ${str(v)}, got ${str(got)}`);
		}
		// Consecutive identical calls count once.
		const calls = toolCalls.filter(
			(call, k) => k === 0 || !same(call, toolCalls[k - 1]),
		);
		if (expected.toolCalls && !same(expected.toolCalls, calls))
			diffs.push(
				`toolCalls: expected ${str(expected.toolCalls)}, got ${str(calls)}`,
			);
	} finally {
		session.unmount();
	}
	return diffs;
}
