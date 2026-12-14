import { brotliDecompressSync } from "node:zlib";

// The pinned Fontkit WOFF2 reader supplies the exact decoded byte length.
// Fonts shipped by this plugin are trusted, local and never user-selected.
export function decompress(data, expectedBytes) {
	if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 16 * 1024 * 1024) {
		throw new Error("Invalid embedded WOFF2 size.");
	}
	const decoded = brotliDecompressSync(data, { maxOutputLength: expectedBytes });
	if (decoded.byteLength !== expectedBytes) throw new Error("Unexpected embedded WOFF2 size.");
	return decoded;
}
