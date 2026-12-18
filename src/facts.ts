/**
 * The facts a frame is built from. Code computes them; the model only lays them out.
 * These are made-up demo numbers for a fictional release, labelled as demo data in every frame.
 */
export type Facts = Record<string, unknown>;

export const DEMO_FACTS: Facts = {
	title: "Release 1.4",
	openBugs: 3,
	mergedPrs: 41,
	testsPassing: 87,
	prsPerDay: [4, 9, 6],
};

/** Numbers written in text, such as "1.4" in "Release 1.4" or "87" in "87%". */
export const NUMBER_IN_TEXT = /\d+(?:\.\d+)?/g;

/** Every number anywhere in the facts, including numbers written inside their strings. */
export function factNumbers(
	facts: unknown,
	out = new Set<number>(),
): Set<number> {
	if (typeof facts === "number") out.add(facts);
	else if (typeof facts === "string")
		for (const m of facts.match(NUMBER_IN_TEXT) ?? []) out.add(Number(m));
	else if (Array.isArray(facts)) for (const v of facts) factNumbers(v, out);
	else if (facts && typeof facts === "object")
		for (const v of Object.values(facts)) factNumbers(v, out);
	return out;
}
