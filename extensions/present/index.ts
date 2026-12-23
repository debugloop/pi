import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToPng, detectSupportedImageMimeTypeFromFile, resizeImage } from "@earendil-works/pi-coding-agent";
import { Container, getCellDimensions, getImageDimensions, getPngDimensions, Image, Text } from "@earendil-works/pi-tui";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { headlessAgent } from "../hcom-headless/index.ts";

// Shows an image to the user in the terminal without sending it to the model.
// The model gets one line of text; the image lives in a file next to the session, and the
// renderer reads it from there, so it also shows again after a reload or resume.
// Mermaid source is rendered here with mmdc in the house theme.
const THEME = fileURLToPath(new URL("./mermaid.json", import.meta.url));
// The scale sets the pixel density. The terminal fits the image to its width, so a large
// diagram stays sharp instead of being capped.
const MERMAID_SCALE = 3;
// Kitty uploads an image as one GPU texture and draws nothing when it exceeds the GPU's limit,
// 16384 px on common hardware. 10000 px stays under it and is still sharp in a 5000 px window.
const DISPLAY_MAX_PX = 10_000;
// Pi's own downscaling can pick JPEG, which loses the transparent background, so the inspect
// copy of a Mermaid diagram is rendered again as a PNG at a scale that fits this limit.
const INSPECT_MAX_PX = 2000;

/** Terminal window size in cells and pixels, from the tty and Pi's cell-size query. */
export interface Screen {
	columns: number;
	rows: number;
	cellWidth: number;
	cellHeight: number;
}

// pi-tui limits an image to a square box by default, which makes a tall image narrow. The user can scroll
// but cannot make the window higher, so the width always wins.
const UNLIMITED_ROWS = 100_000;

/** The size of the shown image: as wide as allowed, and as high as that makes it. */
export function fit(width: number, height: number, screen: Screen, maxWidthCells: number) {
	const columns = Math.max(1, Math.min(screen.columns - 2, maxWidthCells));
	const boxWidth = columns * screen.cellWidth;
	return { rows: Math.max(1, Math.ceil((height * boxWidth) / width / screen.cellHeight)), widthPx: boxWidth };
}

// Below this share of the natural size, diagram text is no longer comfortable to read. Calibrated
// in kitty: 58% was barely readable, and the user found 93% the smallest size that reads well.
// The user widens the window to fix it.
const COMFORTABLE_SHARE = 0.93;

// How far the user widens the window: on demand, and for an exceptional diagram.
const EASY_WIDENING = 2;
const MAX_WIDENING = 3;

/**
 * Where the shown image came from. Mermaid has a natural size, where its text is readable.
 * A file has none: it may be a screenshot or an upscaled render, so only its own size is known.
 */
export type Source = { kind: "mermaid"; scale: number } | { kind: "file"; width: number; height: number };

/** The size line the agent gets back, so it can judge the fit without seeing the image. */
export function sizeReport(width: number, height: number, source: Source, screen: Screen | undefined, maxWidthCells: number): string {
	const mermaid = source.kind === "mermaid";
	const baseWidth = mermaid ? Math.round(width / source.scale) : source.width;
	const baseHeight = mermaid ? Math.round(height / source.scale) : source.height;
	const shrunk = !mermaid && (source.width !== width || source.height !== height)
		? `; it is shown from a ${width}×${height} px copy` : "";
	const base = mermaid
		? `It has a natural size ${baseWidth}×${baseHeight} px (text readable at this size).`
		: `The file is ${baseWidth}×${baseHeight} px${shrunk}.`;
	if (!screen) return base;
	const windowPx = `${screen.columns * screen.cellWidth}×${screen.rows * screen.cellHeight} px`;
	const shown = fit(width, height, screen, maxWidthCells);
	const share = shown.widthPx / baseWidth;
	const parts = [
		shown.rows <= screen.rows
			? `it takes ${shown.rows} of ${screen.rows} rows`
			: `it takes ${shown.rows} rows, more than the ${screen.rows}-row screen, so the user must scroll`,
		`at ${Math.round(share * 100)}% of the ${mermaid ? "natural" : "file"} size`,
	];
	if (mermaid && share < COMFORTABLE_SHARE) {
		const nice = Math.ceil(baseWidth * COMFORTABLE_SHARE) + 2 * screen.cellWidth;
		const factor = nice / (screen.columns * screen.cellWidth);
		const rows = Math.ceil((baseHeight * COMFORTABLE_SHARE) / screen.cellHeight);
		const advice = factor <= EASY_WIDENING ? "the user can do that on demand"
			: factor <= MAX_WIDENING ? "the user does that only for an exceptional diagram"
			: "that is too wide, so change the layout or split the diagram";
		parts.push(`text is smaller than comfortable; it reads well from a window ${nice} px wide ` +
			`(${factor.toFixed(1)}× the current width, ${rows} rows); ${advice}`);
	}
	return `${base} The terminal window is ${windowPx}; at this width ${parts.join(", ")}.`;
}

/** What an agent needs before it draws: the window, and the shapes that are readable without scrolling. */
export function windowReport(screen: Screen | undefined): string {
	if (!screen) return "The terminal window size is unknown.";
	const width = screen.columns * screen.cellWidth, height = screen.rows * screen.cellHeight;
	const shape = (factor: number) =>
		`${Math.floor((width * factor - 2 * screen.cellWidth) / COMFORTABLE_SHARE)} px wide and at least ${((width * factor) / height).toFixed(1)} times as wide as high`;
	return `The terminal window is ${width}×${height} px (${screen.columns}×${screen.rows} cells). ` +
		"An image fills the window width. A diagram is readable and needs no scrolling when its natural size is at most " +
		`${shape(1)}. If the user doubles the window width: at most ${shape(EASY_WIDENING)}.`;
}

function currentScreen(): Screen | undefined {
	const { columns, rows } = process.stdout;
	if (!columns || !rows) return undefined;
	const cell = getCellDimensions();
	return { columns, rows, cellWidth: cell.widthPx, cellHeight: cell.heightPx };
}

export interface PresentDetails {
	path: string;
	width: number;
	height: number;
	inspect: boolean;
}

/** Directory for this session's images: beside the session file, or in the runtime dir without one. */
export function imageDir(ctx: Pick<ExtensionContext, "sessionManager">): string {
	const file = ctx.sessionManager.getSessionFile();
	if (file) return file.replace(/\.jsonl$/, "") + ".images";
	return join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "pi-present", ctx.sessionManager.getSessionId());
}

async function renderMermaid(pi: ExtensionAPI, source: string, output: string, scale: number, signal?: AbortSignal) {
	const work = await mkdtemp(join(tmpdir(), "pi-present-"));
	try {
		const input = join(work, "diagram.mmd");
		await writeFile(input, source);
		const result = await pi.exec(
			"mmdc",
			["--quiet", "--input", input, "--output", output, "--configFile", THEME,
				"--backgroundColor", "transparent", "--scale", scale.toFixed(3)],
			{ signal, timeout: 120_000 },
		);
		if (result.code !== 0) {
			// Keep the parse error; drop the Puppeteer stack trace that follows it.
			const lines = (result.stderr || result.stdout).trim().split("\n");
			const stack = lines.findIndex((line, i) => i > 0 && /^\s*at |^\S+\.\S+ \(https?:/.test(line));
			const message = lines.slice(0, stack > 0 ? stack : 20).join("\n");
			throw new Error(`mmdc failed (exit ${result.code}):\n${message}`);
		}
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * Renders Mermaid at MERMAID_SCALE, or lower so the longest side stays within maxPx.
 * Returns the scale it used. A lower scale keeps the transparent PNG, unlike downscaling the file.
 */
async function renderMermaidWithin(pi: ExtensionAPI, source: string, output: string, maxPx: number, signal?: AbortSignal) {
	await renderMermaid(pi, source, output, MERMAID_SCALE, signal);
	const size = getPngDimensions((await readFile(output)).toString("base64"));
	const largest = size ? Math.max(size.widthPx, size.heightPx) : 0;
	if (largest <= maxPx) return MERMAID_SCALE;
	// Rendering is not exactly linear in scale, so aim a little under the limit.
	const scale = (MERMAID_SCALE * maxPx * 0.97) / largest;
	await renderMermaid(pi, source, output, scale, signal);
	return scale;
}

/** Copies an image file as PNG, downscaled when its longest side exceeds maxPx. Returns the file's own size. */
async function copyAsPng(path: string, output: string, maxPx: number): Promise<Source> {
	const mimeType = await detectSupportedImageMimeTypeFromFile(path);
	if (!mimeType) throw new Error(`Not a supported image (PNG, JPEG, GIF, or WebP): ${path}`);
	let data = (await readFile(path)).toString("base64");
	let type = mimeType;
	const size = getImageDimensions(data, mimeType);
	if (!size) throw new Error(`Cannot read the image size: ${path}`);
	if (Math.max(size.widthPx, size.heightPx) > maxPx) {
		const resized = await resizeImage(Buffer.from(data, "base64"), mimeType, {
			maxWidth: maxPx, maxHeight: maxPx, maxBytes: Number.MAX_SAFE_INTEGER,
		});
		if (!resized) throw new Error(`Cannot downscale ${path} below ${maxPx} px.`);
		({ data, mimeType: type } = resized);
	}
	const png = type === "image/png" ? { data } : await convertToPng(data, type);
	if (!png) throw new Error(`Cannot convert ${type} to PNG: ${path}`);
	await writeFile(output, Buffer.from(png.data, "base64"));
	return { kind: "file", width: size.widthPx, height: size.heightPx };
}

/** The image block for the model: at most INSPECT_MAX_PX on its longest side, PNG for diagrams. */
async function inspectCopy(
	pi: ExtensionAPI,
	mermaid: string | undefined,
	bytes: Buffer,
	output: string,
	size: { widthPx: number; heightPx: number },
	signal?: AbortSignal,
) {
	const largest = Math.max(size.widthPx, size.heightPx);
	if (largest <= INSPECT_MAX_PX) return { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/png" };
	if (mermaid !== undefined) {
		const small = output.replace(/\.png$/, ".inspect.png");
		await renderMermaidWithin(pi, mermaid, small, INSPECT_MAX_PX, signal);
		const data = (await readFile(small)).toString("base64");
		await rm(small, { force: true });
		return { type: "image" as const, data, mimeType: "image/png" };
	}
	// A photo or screenshot may come back as JPEG; it has no transparency to lose.
	const resized = await resizeImage(bytes, "image/png", { maxWidth: INSPECT_MAX_PX, maxHeight: INSPECT_MAX_PX });
	if (!resized) throw new Error(`Cannot downscale ${output} for inspection.`);
	return { type: "image" as const, data: resized.data, mimeType: resized.mimeType };
}

export default function (pi: ExtensionAPI) {
	const maxWidthCells = () => pi.getSettings().terminal?.imageWidthCells ?? 60;

	// Only a session the user watches in the terminal can show an image.
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui" && !headlessAgent(process.env)) return;
		pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "present"));
	});

	pi.registerTool({
		name: "present",
		label: "Present",
		description:
			"Show a Mermaid diagram or an image file to the user inline in the terminal. " +
			"The image does not enter your context: you get its stored path, its natural size (Mermaid) or file size, the terminal window size, and how many terminal rows it takes. " +
			"Pass mermaid or path, not both. Pass neither to get only the terminal window size and the diagram shapes that fit it. Mermaid renders in the house dark theme on a transparent background. " +
			"Set inspect to true only when you must check the rendered result yourself; it adds the image to your context.",
		promptSnippet: "Show a Mermaid diagram or an image file to the user without adding it to your context",
		promptGuidelines: [
			"Use present to show a diagram to the user in chat. The terminal does not render ```mermaid blocks; pass the Mermaid source to present instead. Keep ```mermaid blocks for files, GitHub, and other Markdown that a renderer reads.",
			"Use present instead of read to show an image the user should see. Use read only when you need to look at the image yourself.",
			"Before you draw a diagram with more than a few nodes, call present without arguments to get the window size. An image always fills the window width, so its height follows from its shape. The user can widen the window but not make it higher: double the width on demand, triple it only for an exceptional diagram.",
			"For a present diagram, readable text comes first. No scrolling comes second: prefer a wide layout, for example flowchart LR, over a tall one. If the result says that the text is too small, tell the user the window width it names, or change the layout when that is too wide. If it says that the user must scroll, try one wider layout, and keep the tall one only if the wider one is not readable.",
		],
		parameters: Type.Object({
			mermaid: Type.Optional(Type.String({ description: "Mermaid source to render." })),
			path: Type.Optional(Type.String({ description: "Image file to show (PNG, JPEG, GIF, or WebP)." })),
			inspect: Type.Optional(
				Type.Boolean({ description: "Also return the image to you, downscaled to 2000 px. Default false." }),
			),
		}),
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			if (params.mermaid !== undefined && params.path !== undefined) throw new Error("Pass mermaid or path, not both.");
			if (params.mermaid === undefined && params.path === undefined) {
				return { content: [{ type: "text", text: windowReport(currentScreen()) }], details: undefined };
			}
			const dir = imageDir(ctx);
			await mkdir(dir, { recursive: true });
			const output = join(dir, `${toolCallId.replace(/[^\w-]/g, "_")}.png`);
			const source: Source = params.mermaid !== undefined
				? { kind: "mermaid", scale: await renderMermaidWithin(pi, params.mermaid, output, DISPLAY_MAX_PX, signal) }
				: await copyAsPng(resolve(ctx.cwd, params.path!.replace(/^@/, "")), output, DISPLAY_MAX_PX);

			const bytes = await readFile(output);
			const size = getPngDimensions(bytes.toString("base64"));
			if (!size) throw new Error(`Rendered file is not a readable PNG: ${output}`);
			const inspect = params.inspect === true;
			const details: PresentDetails = { path: output, width: size.widthPx, height: size.heightPx, inspect };
			const text = `Shown to the user: ${output}. ` +
				sizeReport(size.widthPx, size.heightPx, source, currentScreen(), maxWidthCells());
			if (!inspect) {
				return {
					content: [{ type: "text", text: `${text} The image is not in your context.` }],
					details,
				};
			}
			return {
				content: [{ type: "text", text }, await inspectCopy(pi, params.mermaid, bytes, output, size, signal)],
				details,
			};
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const what = args.mermaid !== undefined
				? `mermaid (${args.mermaid.split("\n").length} lines)`
				: (args.path ?? "window size");
			text.setText(theme.fg("toolTitle", theme.bold("present ")) + theme.fg("muted", what));
			return text;
		},
		renderResult(result, { isPartial }, theme, context) {
			const details = result.details as PresentDetails | undefined;
			if (isPartial || context.isError || !details) {
				const message = result.content.find((block) => block.type === "text")?.text ?? "";
				return new Text(context.isError ? theme.fg("error", message) : "", 0, 0);
			}
			const caption = theme.fg("dim", `${details.path} (${details.width}×${details.height})`);
			// With inspect, Pi already draws the image block from the result content.
			if (details.inspect || !context.showImages) return new Text(caption, 0, 0);
			if (!existsSync(details.path)) return new Text(theme.fg("warning", `Image missing: ${details.path}`), 0, 0);
			const previous = context.lastComponent as Container | undefined;
			if (previous) return previous;
			const container = new Container();
			container.addChild(
				new Image(
					readFileSync(details.path).toString("base64"),
					"image/png",
					{ fallbackColor: (s) => theme.fg("toolOutput", s) },
					{ maxWidthCells: maxWidthCells(), maxHeightCells: UNLIMITED_ROWS, filename: details.path },
					{ widthPx: details.width, heightPx: details.height },
				),
			);
			container.addChild(new Text(caption, 0, 0));
			return container;
		},
	});
}
