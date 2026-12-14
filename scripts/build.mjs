import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const project = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(project, "dist");
const assets = path.join(dist, "assets");
if (fs.existsSync(dist)) {
	const root = fs.lstatSync(dist);
	if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Refusing to build into a linked dist directory.");
	for (const entry of fs.readdirSync(dist, { withFileTypes: true })) {
		if (entry.name === "assets" && entry.isDirectory() && !entry.isSymbolicLink()) {
			for (const asset of fs.readdirSync(assets, { withFileTypes: true })) {
				if (!asset.isFile() || asset.isSymbolicLink() || !["LICENSE.txt","NOTICE.txt","LEARNHARNESS-NOTICE.txt","THIRD-PARTY-NOTICES.txt"].includes(asset.name)) {
					throw new Error("Unexpected entry in dist/assets. Move it out: " + asset.name);
				}
			}
			continue;
		}
		if (!entry.isFile() || entry.isSymbolicLink() || !["manifest.json", "main.js", "backend.cjs", "styles.css"].includes(entry.name)) {
			throw new Error("Unexpected entry in dist. Move it out before building: " + entry.name);
		}
	}
} else {
	// lstat rejects a dangling symlink too; existsSync alone follows it.
	try {
		fs.lstatSync(dist);
		throw new Error("Refusing to build into a linked dist directory.");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	fs.mkdirSync(dist);
}

function thirdPartyNotices(results) {
	const dependencies = new Map();
	const missing = [];
	const files = new Set(results.flatMap(result => Object.keys(result.metafile.inputs)));
	for (const source of files) {
		let cursor = path.dirname(path.resolve(project, source));
		while (/(?:^|[\\/])node_modules(?:$|[\\/])/.test(cursor)) {
			const packageFile = path.join(cursor, "package.json");
			if (fs.existsSync(packageFile)) {
				const pkg = JSON.parse(fs.readFileSync(packageFile, "utf8"));
				if (typeof pkg.name === "string" && typeof pkg.version === "string") {
					const key = pkg.name + " " + pkg.version;
					if (!dependencies.has(key)) {
						const notices = fs.readdirSync(cursor, { withFileTypes: true })
							.filter(file => file.isFile() && /^(?:licen[cs]e|copying|notice)(?:$|[._ -])/i.test(file.name))
							.map(file => file.name + "\n" + fs.readFileSync(path.join(cursor, file.name), "utf8").trim());
						// The separate TeX data package declares Apache-2.0 but omits
						// the text. Include both it and the glyphs' SIL notice.
						if (pkg.name === "@mathjax/mathjax-tex-font" && pkg.version === "4.1.3" && pkg.license === "Apache-2.0") {
							notices.push(fs.readFileSync(path.join(project, "node_modules/@mathjax/src/LICENSE"), "utf8"));
							const ofl = fs.readFileSync(path.join(project, "node_modules/@fontsource/noto-sans/LICENSE"), "utf8");
							if (!ofl.includes("SIL OPEN FONT LICENSE Version 1.1")) throw new Error("Missing font license");
							notices.push("MathJax TeX glyphs: Copyright (c) 2022, MathJax, Inc. (www.mathjax.org)\n" + ofl.slice(ofl.indexOf("SIL OPEN FONT LICENSE Version 1.1")));
						}
						// dfa's npm tarball names Devon Govett and MIT but has
						// no separate license file. Include the MIT text locally.
						if (pkg.name === "dfa" && pkg.version === "2.0.0" && pkg.license === "MIT" && pkg.author?.startsWith("Devon Govett ")) {
							const mit = fs.readFileSync(path.join(project, "node_modules/fontkit/LICENSE"), "utf8");
							if (!mit.includes("Permission is hereby granted")) throw new Error("Missing MIT text");
							notices.push("MIT License\n\nCopyright (c) Devon Govett\n\n" + mit.slice(mit.indexOf("Permission is hereby granted")));
						}
						if (!notices.length) missing.push(key);
						dependencies.set(key, key + " · " + (pkg.license ?? "license text below") + "\n\n" + notices.join("\n\n"));
					}
					break;
				}
			}
			const parent = path.dirname(cursor);
			if (parent === cursor) break;
			cursor = parent;
		}
	}
	if (missing.length) throw new Error("Missing third-party license notices: " + JSON.stringify(missing.sort()));
	return "Third-party code included in the generated plugin bundles. Original licenses follow.\n\n"
		+ [...dependencies].sort(([a],[b]) => a.localeCompare(b)).map(([,value]) => value).join("\n\n" + "—".repeat(38) + "\n\n") + "\n";
}
const config = { absWorkingDir: project, bundle: true, minify: true, legalComments: "eof", charset: "utf8", write: false, metafile: true };
const backendBuiltins = ["node:crypto", "node:zlib", "node:fs", "node:path"];
const fontkitBrotli = {
	name: "fontkit-node-brotli",
	setup(bundler) {
		bundler.onResolve({ filter: /^brotli\/decompress\.js$/ }, ({ importer }) => {
			const source = path.relative(project, importer).split(path.sep).join("/");
			if (!/^node_modules\/fontkit\/dist\/browser\/chunks\/browser-[\w-]+\.js$/.test(source)) {
				throw new Error("Unexpected consumer of the Fontkit WOFF2 Brotli adapter: " + source);
			}
			return { path: path.join(project, "scripts", "fontkit-brotli.mjs") };
		});
	},
};
const [frontend, backend] = await Promise.all([
	build({ ...config, entryPoints: ["src/main.ts"], platform: "browser", format: "esm", target: "es2022" }),
	build({
		// Prefer the portable PDF/font implementations: their Unicode tries
		// and glyph resources are embedded, not read from runtime paths.
		...config, entryPoints: ["src/backend.ts"], platform: "neutral", format: "cjs", target: "node22",
		mainFields: ["module", "main"], external: backendBuiltins, plugins: [fontkitBrotli],
		// PDFKit's portable entry registers its *embedded* color profile by
		// URL. Supply a memory key, not a local path, in our CommonJS bundle.
		define: { "import.meta.url": JSON.stringify("memory://cheat-sheet/pdfkit.mjs") },
		loader: { ".woff": "binary" },
		// Avoid MathJax's default (dynamically extended) font in the offline bundle.
		alias: { "#default-font/svg/default.js": "@mathjax/mathjax-tex-font/js/svg/default.js" },
	}),
]);
for (const output of Object.values(backend.metafile.outputs)) {
	for (const item of output.imports) {
		if (item.external && !backendBuiltins.includes(item.path)) throw new Error("Unexpected backend import: " + item.path);
	}
}
const distributionNotices = thirdPartyNotices([frontend, backend]);
if (!fs.existsSync(assets)) fs.mkdirSync(assets);
for (const [source, target] of [["LICENSE","LICENSE.txt"], ["NOTICE.md","NOTICE.txt"], ["LEARNHARNESS-NOTICE.md","LEARNHARNESS-NOTICE.txt"]]) {
	fs.copyFileSync(path.join(project, source), path.join(assets, target));
}
fs.writeFileSync(path.join(assets, "THIRD-PARTY-NOTICES.txt"), distributionNotices);
for (const [file, contents] of [
	["main.js", frontend.outputFiles[0].contents], ["backend.cjs", backend.outputFiles[0].contents],
	["styles.css", fs.readFileSync(path.join(project, "styles.css"))],
	["manifest.json", fs.readFileSync(path.join(project, "manifest.json"))],
]) fs.writeFileSync(path.join(dist, file), contents);
console.log("Built " + dist);
