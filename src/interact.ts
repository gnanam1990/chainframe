// Copied from Inkback (gnanam1990/inkback, MIT), same author.
/**
 * Interactions replayed through the OpenUI runtime on the host: a click, typing, or picking a value.
 *
 * The handler walk follows lang-core's headless interaction runner
 * (runtime/renderer/__tests__/conformance.interactions.test.ts, thesysdev/openui, MIT): Form
 * passes its name down, Input, Select and Button register handlers, other components pass through.
 */
import {
	isElementNode,
	resolveStateField,
	type ElementNode,
} from "@openuidev/lang-core";
import type { RendererView } from "@openuidev/lang-core/runtime";
import { blockId } from "./compile";
import type { FrameSession } from "./session";

export type Interaction =
	| { click: string }
	| { type: [string, string] }
	| { select: [string, string] }
	| { tool: string; result: unknown };

export interface Handlers {
	clicks: Map<string, () => unknown>;
	inputs: Map<string, (text: string) => void>;
}

/** A field that writes to its bound $variable, or else to its form under `componentType`. */
function fieldWriter(
	view: RendererView,
	p: Record<string, unknown>,
	formName: string | undefined,
	componentType: string,
) {
	const field = resolveStateField(
		p.name as string,
		p.value,
		view.store,
		view.evaluationContext,
		(fieldName) => view.getFieldValue(formName, fieldName),
		(fieldName, next) =>
			view.setFieldValue(formName, undefined, fieldName, next),
	);
	return (text: string) =>
		field.isReactive
			? field.setValue(text)
			: view.setFieldValue(formName, componentType, p.name as string, text);
}

/** Walk the evaluated tree and collect its handlers by id. */
export function handlersOf(
	view: RendererView,
	root: ElementNode | null,
): Handlers {
	const handlers: Handlers = { clicks: new Map(), inputs: new Map() };
	const visit = (value: unknown, formName: string | undefined): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item, formName);
			return;
		}
		if (!isElementNode(value)) return;
		const p = value.props as Record<string, unknown>;
		const id = blockId(value);
		switch (value.typeName) {
			case "Form":
				visit(p.children, p.name as string);
				return;
			case "Input":
				handlers.inputs.set(id, fieldWriter(view, p, formName, "input"));
				return;
			case "Select":
				handlers.inputs.set(id, fieldWriter(view, p, formName, "select"));
				return;
			case "Button":
				handlers.clicks.set(id, () =>
					view.triggerAction(p.label as string, formName, p.action as never),
				);
				return;
			default:
				for (const v of Object.values(p)) visit(v, formName);
		}
	};
	visit(root, undefined);
	return handlers;
}

/** A few macrotask turns, each followed by the re-render it scheduled (as react-lang's runner). */
export async function settle(session: FrameSession): Promise<void> {
	for (let k = 0; k < 5; k++) {
		await new Promise((r) => setTimeout(r, 0));
		await session.settled();
	}
}

/** Apply one interaction to a mounted session. Returns an error message, or null when it ran. */
export async function applyInteraction(
	session: FrameSession,
	step: Interaction,
): Promise<string | null> {
	if ("tool" in step) return null; // tool results are set by the caller before or between steps
	const view = session.view();
	const root = session.tree()?.root ?? null;
	if (!view) return "nothing is mounted";
	const { clicks, inputs } = handlersOf(view, root);
	if ("click" in step) {
		const handler = clicks.get(step.click);
		if (!handler) return `nothing rendered for ${step.click}`;
		await handler();
	} else {
		const [id, text] = "type" in step ? step.type : step.select;
		const handler = inputs.get(id);
		if (!handler) return `nothing rendered for ${id}`;
		handler(text);
	}
	await settle(session);
	return null;
}
