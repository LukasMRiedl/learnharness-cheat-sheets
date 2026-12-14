import { test } from "node:test";
import assert from "node:assert/strict";
import { brotliCompressSync } from "node:zlib";
import { decompress } from "../scripts/fontkit-brotli.mjs";

test("the bounded WOFF2 Brotli adapter decodes binary bytes without truncation", () => {
	const bytes = Buffer.from([0, 0x7f, 0xff, 0, 0x42, 0x42, 0x42]);
	const payload = new Uint8Array(brotliCompressSync(bytes));
	assert.deepEqual(decompress(payload, bytes.length), bytes);
	assert.throws(() => decompress(payload, bytes.length - 1));
	assert.throws(() => decompress(payload, bytes.length + 1), /Unexpected embedded WOFF2 size/);
	for (const size of [undefined, 0, -1, 0.5, 16 * 1024 * 1024 + 1]) {
		assert.throws(() => decompress(payload, size), /Invalid embedded WOFF2 size/);
	}
	assert.throws(() => decompress(Uint8Array.from([0xff, 0xff]), 10));
});
