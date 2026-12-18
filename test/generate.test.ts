import { describe, expect, it, vi } from "vitest";
import { CAPS, fallbackProgram, generate, guardProgram } from "../src/generate";
import { chainframeLibrary, chainframePrompt } from "../src/library";

const facts = {
	title: "Release 1.4",
	openBugs: 3,
	mergedPrs: 41,
	testsPassing: 87,
	prsPerDay: [4, 9, 6],
};

describe("library and prompt", () => {
	it("validates component props with zod", () => {
		const metric = chainframeLibrary.components.Metric.props;
		expect(metric.safeParse({ label: "Bugs", value: 3 }).success).toBe(true);
		expect(metric.safeParse({ label: "Bugs", value: "three" }).success).toBe(
			false,
		);
	});

	it("builds the system prompt from the library and bans chat and URL actions", () => {
		const prompt = chainframePrompt();
		expect(prompt).toContain("BarChart(");
		expect(prompt).toMatch(/Never use @ToAssistant or @OpenUrl/);
	});
});

describe("program guard", () => {
	it("accepts a program that uses known components and numbers from the facts", () => {
		const ok = `root = Stack([Card("Release 1.4", [Metric("Open bugs", 3), ProgressBar("Tests", 87, 100)])])`;
		expect(guardProgram(ok, facts)).toEqual({ ok: true });
	});

	it("rejects unknown components", () => {
		const r = guardProgram(`root = Stack([Marquee("hi")])`, facts);
		expect(r).toMatchObject({ ok: false });
		expect((r as { reason: string }).reason).toMatch(/Marquee/);
	});

	it("rejects numbers the facts do not contain", () => {
		const r = guardProgram(`root = Stack([Metric("Open bugs", 5)])`, facts);
		expect((r as { reason: string }).reason).toMatch(/number 5/);
	});

	it("rejects numbers written inside strings unless the facts hold them", () => {
		const r = guardProgram(`root = Stack([Text("12 open bugs")])`, facts);
		expect((r as { reason: string }).reason).toMatch(/number 12/);
		expect(
			guardProgram(
				`root = Stack([Text("3 open bugs, 87% passing"), Tag("v1.4")])`,
				facts,
			),
		).toEqual({ ok: true });
	});

	it("rejects actions, size, node count and depth over the caps", () => {
		expect(
			guardProgram(`root = Stack([Button("Go", @ToAssistant("x"))])`, facts).ok,
		).toBe(false);
		expect(
			guardProgram(`root = Stack([Text("${"x".repeat(CAPS.chars)}")])`, facts)
				.ok,
		).toBe(false);
		const many = Array.from({ length: CAPS.nodes }, () => `Text("a")`).join(
			", ",
		);
		expect(guardProgram(`root = Stack([${many}])`, facts).ok).toBe(false);
		let deep = `Text("a")`;
		for (let i = 0; i < CAPS.depth; i++) deep = `Stack([${deep}])`;
		expect(guardProgram(`root = ${deep}`, facts).ok).toBe(false);
	});

	it("builds a labelled fallback from the facts that passes the guard", () => {
		const program = fallbackProgram(facts, "model output was invalid");
		expect(program).toContain("fallback");
		expect(guardProgram(program, facts)).toEqual({ ok: true });
	});
});

describe("generate", () => {
	it("replays a recorded program by default, with no key and no network", async () => {
		const fetchSpy = vi.fn();
		const out = await generate({
			question: "status",
			facts,
			env: {},
			fetch: fetchSpy as never,
		});
		expect(out.mode).toBe("replay");
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(guardProgram(out.program, facts)).toEqual({ ok: true });
	});

	it("falls back to the code-built program when live output fails the guard", async () => {
		const body = `data: ${JSON.stringify({ choices: [{ delta: { content: 'root = Stack([Marquee("x")])' } }] })}\n\ndata: [DONE]\n\n`;
		const fakeFetch = vi.fn(async () => new Response(body, { status: 200 }));
		const out = await generate({
			question: "status",
			facts,
			env: {
				GENERATION_MODE: "live",
				THESYS_API_KEY: "test-key",
				MODEL_NAME: "m",
			},
			fetch: fakeFetch as never,
		});
		expect(fakeFetch).toHaveBeenCalledOnce();
		expect(out.mode).toBe("replay");
		expect(out.reason).toMatch(/Marquee/);
		expect(out.program).toContain("fallback");
	});

	it("uses a live program that passes the guard", async () => {
		const live = 'root = Stack([Metric("Open bugs", 3)])';
		const body = `data: ${JSON.stringify({ choices: [{ delta: { content: live } }] })}\n\ndata: [DONE]\n\n`;
		const out = await generate({
			question: "bugs?",
			facts,
			env: {
				GENERATION_MODE: "live",
				THESYS_API_KEY: "test-key",
				MODEL_NAME: "m",
			},
			fetch: (async () => new Response(body)) as never,
		});
		expect(out).toMatchObject({ mode: "live", program: live });
	});
});
