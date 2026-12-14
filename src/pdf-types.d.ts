declare module "*.woff" {
	const bytes: Uint8Array;
	export default bytes;
}

// Only the documented font-coverage query is needed alongside PDFKit.
declare module "fontkit" {
	export function create(font: Uint8Array): { hasGlyphForCodePoint(point: number): boolean };
}
