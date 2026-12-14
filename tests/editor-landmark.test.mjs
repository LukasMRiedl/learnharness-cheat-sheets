import assert from "node:assert/strict";
import test from "node:test";
import { parseLandmarks, replaceEditorText } from "../src/editor-landmark.ts";

test("landmarks use source offsets, not lookalike headings inside code or TeX", () => {
	const source = "# Review\n\nHead one\n========\n\n~~~md\n# Hiding in code\n~~~\n\n$$\n# Hiding in TeX\n$$\n\n## Repeat\n\nA wrapped **paragraph**.\n\n## Repeat\n\n| A | B |\n| --- | --- |\n| x | y |\n";
	const parsed = parseLandmarks(source);
	assert.deepEqual(parsed.map(row => row.key), [
		"H1:Review", "H1:Head one", "PRE:# Hiding in code", "H2:Repeat",
		"P:A wrapped paragraph.", "H2:Repeat", "TABLE:A\u001FB",
	]);
	assert.equal(parsed[4].offset, source.indexOf("A wrapped"));
	assert.equal(parsed[5].offset, source.lastIndexOf("## Repeat"));
	assert.deepEqual(parseLandmarks("x".repeat(200_001)), []);
	assert.deepEqual(parseLandmarks("## Repeat\n\n".repeat(351)), []);
});

test("normalized equivalent snapshots never modify undo, selection or scroll", () => {
	let writes = 0;
	let value = "First\nSecond";
	const editor = {
		get value() { return value; },
		set value(next) { writes++; value = next; },
	};
	replaceEditorText(editor, "First\r\nSecond");
	assert.equal(writes, 0);
});

test("external text replacement preserves focused selection and vertical position", () => {
	let value = "First\nKeep me\nLast";
	const ownerDocument = { activeElement: null };
	const editor = {
		ownerDocument, selectionStart: 6, selectionEnd: 13, selectionDirection: "backward", scrollTop: 275,
		get value() { return value; },
		set value(next) { value = next; this.scrollTop = 0; this.selectionStart = this.selectionEnd = next.length; },
		setSelectionRange(from, to, dir) { this.selectionStart = from; this.selectionEnd = to; this.selectionDirection = dir; },
	};
	ownerDocument.activeElement = editor;
	replaceEditorText(editor, "Intro\nFirst\r\nKeep me\r\nLast");
	assert.equal(editor.value, "Intro\nFirst\nKeep me\nLast");
	assert.deepEqual([editor.selectionStart, editor.selectionEnd, editor.selectionDirection, editor.scrollTop], [12, 19, "backward", 275]);
});
