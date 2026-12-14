/** Export formatters ported from the normal fork; independent of host runtime. */
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType, type ParagraphChild } from "docx";
/** A safe file name for exports: "<session title> - cheat sheet.<ext>". */
export function cheatSheetWordFileName(title: string): string {
	const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Session";
	return `${base} - cheat sheet.docx`;
}

type Node = { type: string; value?: string; depth?: number; ordered?: boolean; url?: string; children?: Node[] };
const MONO = "Consolas";

function inline(nodes: Node[] | undefined, style: { bold?: boolean; italics?: boolean; strike?: boolean } = {}): ParagraphChild[] {
	const runs: ParagraphChild[] = [];
	for (const node of nodes ?? []) {
		switch (node.type) {
			case "text": runs.push(new TextRun({ text: node.value ?? "", ...style })); break;
			case "strong": runs.push(...inline(node.children, { ...style, bold: true })); break;
			case "emphasis": runs.push(...inline(node.children, { ...style, italics: true })); break;
			case "delete": runs.push(...inline(node.children, { ...style, strike: true })); break;
			case "inlineCode": runs.push(new TextRun({ text: node.value ?? "", font: MONO, ...style })); break;
			case "break": runs.push(new TextRun({ text: "", break: 1 })); break;
			case "link": runs.push(...inline(node.children, style), new TextRun({ text: node.url ? ` (${node.url})` : "", ...style })); break;
			default: runs.push(new TextRun({ text: toString(node as never), ...style }));
		}
	}
	return runs;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

function blocks(nodes: Node[] | undefined, level = 0): (Paragraph | Table)[] {
	const out: (Paragraph | Table)[] = [];
	for (const node of nodes ?? []) {
		switch (node.type) {
			case "heading": out.push(new Paragraph({ heading: HEADINGS[Math.min(5, (node.depth ?? 1) - 1)], children: inline(node.children) })); break;
			case "paragraph": out.push(new Paragraph({ children: inline(node.children), ...(level ? { indent: { left: 360 * level } } : {}) })); break;
			case "code":
				for (const line of (node.value ?? "").split("\n")) out.push(new Paragraph({ children: [new TextRun({ text: line || " ", font: MONO, size: 19 })], spacing: { after: 0 }, indent: { left: 360 * (level + 1) } }));
				out.push(new Paragraph({ children: [] }));
				break;
			case "math": out.push(new Paragraph({ children: [new TextRun({ text: node.value ?? "", font: MONO })], alignment: AlignmentType.CENTER })); break;
			case "thematicBreak": out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 1 } } })); break;
			case "blockquote": out.push(...blocks(node.children, level + 1)); break;
			case "list": {
				let n = 1;
				for (const item of node.children ?? []) {
					const [first, ...rest] = item.children ?? [];
					const marker = node.ordered ? `${n++}. ` : "• ";
					out.push(new Paragraph({ children: [new TextRun({ text: marker }), ...(first?.type === "paragraph" ? inline(first.children) : inline(first ? [first] : []))], indent: { left: 360 * (level + 1), hanging: 260 } }));
					out.push(...blocks(rest, level + 1));
				}
				break;
			}
			case "table":
				out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: (node.children ?? []).map((row, r) => new TableRow({
					children: (row.children ?? []).map(cell => new TableCell({ children: [new Paragraph({ children: inline(cell.children, r === 0 ? { bold: true } : {}) })] })),
				})) }));
				out.push(new Paragraph({ children: [] }));
				break;
			case "html": out.push(new Paragraph({ children: [new TextRun({ text: node.value ?? "" })] })); break;
			default: { const text = toString(node as never); if (text.trim()) out.push(new Paragraph({ children: [new TextRun({ text })] })); }
		}
	}
	return out;
}

export async function cheatSheetDocx(markdown: string, title: string): Promise<Buffer> {
	const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Node;
	const doc = new Document({
		creator: "LearnHarness", title: `${title} - cheat sheet`,
		sections: [{ children: [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(title)] }), ...blocks(tree.children)] }],
	});
	return Packer.toBuffer(doc);
}
