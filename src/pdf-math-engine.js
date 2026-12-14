// Keep MathJax 4.1.3's inconsistent third-party generic declarations outside
// the SDK type graph, without globally disabling strict library checking.
import { mathjax } from "@mathjax/src/js/mathjax.js";
import { TeX } from "@mathjax/src/js/input/tex.js";
import "@mathjax/src/js/input/tex/ams/AmsConfiguration.js";
import { SVG } from "@mathjax/src/js/output/svg.js";
import { MathJaxTexFont } from "@mathjax/mathjax-tex-font/js/svg.js";
import { liteAdaptor } from "@mathjax/src/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "@mathjax/src/js/handlers/html.js";

export const dom = liteAdaptor();
RegisterHTMLHandler(dom);

export function converter() {
	const invalid = () => { throw new Error("Unsupported formula."); };
	const input = new TeX({
		packages: ["base", "ams"], maxBuffer: 4096, maxMacros: 300, maxTemplateSubtitutions: 300,
		formatError: invalid,
	});
	// PDF line wrapping places the entire formula as a single baseline box.
	const output = new SVG({ fontData: MathJaxTexFont, fontCache: "none", blacker: 0, linebreaks: { inline: false } });
	const math = mathjax.document("", { InputJax: input, OutputJax: output });
	return (tex, display) => {
		input.reset();
		return math.convert(tex, { display });
	};
}
