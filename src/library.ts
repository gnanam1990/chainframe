/**
 * The Chainframe component library: the vocabulary the model writes and the contract can draw.
 *
 * Renderer-free definitions (`component: null`): lang-core uses them for the prompt, the parser
 * schema and prop validation. Names and signatures match the OpenUI 1.0 fixture library where
 * they overlap (Stack, Card, Text, Tag, Metric, Button, Table, Col), so fixture programs compile
 * to the same opcodes. Buttons carry no action: on chain they are drawn, never run.
 */
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import { z } from "zod/v4";

const children = z.array(z.any());

const component = <T extends z.ZodObject>(
	name: string,
	description: string,
	props: T,
) => defineComponent({ name, description, props, component: null as never });

export const COMPONENTS = [
	component(
		"Stack",
		"Lays children out top to bottom, or side by side with direction row (up to four short items).",
		z.object({
			children: children.describe("Components, in reading order"),
			direction: z.enum(["row", "column"]).optional(),
		}),
	),
	component(
		"Card",
		"A framed group with a bold title.",
		z.object({ title: z.string(), children: children.optional() }),
	),
	component(
		"Text",
		"A paragraph, or a large heading.",
		z.object({
			text: z.string(),
			variant: z.enum(["body", "heading"]).optional(),
		}),
	),
	component(
		"Tag",
		"A small status pill.",
		z.object({
			text: z.string(),
			color: z.enum(["gray", "green", "red"]).optional(),
		}),
	),
	component(
		"Metric",
		"A labelled number. Copy the number exactly from the facts.",
		z.object({ label: z.string(), value: z.number() }),
	),
	component(
		"Button",
		"A labelled button. On chain it is drawn but never runs anything.",
		z.object({
			label: z.string(),
			variant: z.enum(["primary", "secondary"]).optional(),
		}),
	),
	component(
		"Table",
		"Columns of values; each column is a Col.",
		z.object({ columns: children.describe("Col components") }),
	),
	component(
		"Col",
		"One table column: a header and its values, top to bottom.",
		z.object({ label: z.string(), data: z.array(z.any()).optional() }),
	),
	component(
		"ProgressBar",
		"Progress toward a total, drawn as a bar with its percentage.",
		z.object({
			label: z.string(),
			value: z.number(),
			max: z.number().optional(),
		}),
	),
	component(
		"BarChart",
		"Horizontal bars for up to 16 non-negative values, one label each.",
		z.object({
			title: z.string(),
			labels: z.array(z.string()),
			values: z.array(z.number()),
		}),
	),
	component("Divider", "A thin horizontal rule.", z.object({})),
];

export const chainframeLibrary = createLibrary({
	root: "Stack",
	components: COMPONENTS,
});
export const COMPONENT_NAMES = new Set(COMPONENTS.map((c) => c.name));

export const PREAMBLE = [
	"You design one frame that a Solidity contract will draw as SVG, block by block, on a local test chain.",
	"Answer only with an OpenUI Lang program. The root is a Stack; each of its children becomes one block on chain, so put the most important block first.",
	"The host computes every fact. You only choose components, their order and short labels.",
].join("\n");

export function chainframePrompt(): string {
	return chainframeLibrary.prompt({
		preamble: PREAMBLE,
		additionalRules: [
			"Every number in the program must be copied exactly from the facts; never compute, round or invent one.",
			"Keep text short: the frame is 480 px wide and long paragraphs cost gas to draw.",
			"Never use @ToAssistant or @OpenUrl, never write actions, and never use components that are not listed above.",
		],
	});
}
