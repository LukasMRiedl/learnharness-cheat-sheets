import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { zipSync, unzipSync } from "fflate";

const root = path.resolve(import.meta.dirname, "..");
const data = file => fs.readFileSync(path.join(root, file));
const { id, version } = JSON.parse(data("dist/manifest.json"));
assert.equal(id, "session-cheat-sheets");
assert.equal(version, JSON.parse(data("package.json")).version);
assert.match(version, /^\d+\.\d+\.\d+$/);
const files = [
	"manifest.json", "main.js", "backend.cjs", "styles.css",
	"assets/LICENSE.txt", "assets/NOTICE.txt", "assets/LEARNHARNESS-NOTICE.txt", "assets/THIRD-PARTY-NOTICES.txt",
];
const archive = {};
let total = 0;
for (const file of files) {
	const entry = path.join(root, "dist", file);
	assert.ok(fs.lstatSync(entry).isFile());
	const bytes = fs.readFileSync(entry);
	assert.ok(bytes.length > 0 && bytes.length <= 16 * 1024 * 1024);
	total += bytes.length;
	archive[id + "/dist/" + file] = bytes;
}
assert.ok(total <= 48 * 1024 * 1024);
const zip = zipSync(archive, { level: 8, mtime: new Date(2026, 11, 14) });
assert.ok(zip.length <= 16 * 1024 * 1024);
const check = unzipSync(zip);
assert.equal(Object.keys(check).length, files.length);
for (const [key, bytes] of Object.entries(archive)) assert.deepEqual(Buffer.from(check[key]), bytes);
const dir = path.join(root, "artifacts");
if (!fs.existsSync(dir)) fs.mkdirSync(dir);
assert.ok(fs.lstatSync(dir).isDirectory());
const name = id + "-" + version + ".zip";
const sha = createHash("sha256").update(zip).digest("hex");
for (const [filename, body] of [[name, zip], [name + ".sha256", sha + "  " + name + "\n"]]) {
	const file = path.join(dir, filename);
	if (fs.existsSync(file)) {
		const st = fs.lstatSync(file);
		assert.ok(st.isFile() && st.nlink === 1);
	}
	fs.writeFileSync(file, body);
}
console.log(name, zip.length, "bytes", sha);
