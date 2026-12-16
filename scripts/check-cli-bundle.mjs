// Fails when the CLI bundle contains a path of the machine that built it.
//
// webpack used to replace import.meta.url in src/pow/pow.ts with the file
// URL of the source on the build machine. The published CLI then looked for
// lib/pow.js under that machine's checkout and could not generate PoW
// anywhere else. webpack.cli.config.cjs now derives import.meta.url from
// Node's __filename at run time; this check keeps it that way.
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const bundlePath = fileURLToPath(new URL("../dist/cli/cli.cjs", import.meta.url));
const bundle = readFileSync(bundlePath, "utf8");

const problems = [];
for (const needle of [pathToFileURL(root).href, root]) {
    if (bundle.includes(needle)) problems.push(`contains the build path ${needle}`);
}
const fileUrl = bundle.match(/file:\/\/\/[^"'`\s)]*/);
if (fileUrl) problems.push(`contains the file URL ${fileUrl[0]}`);

if (problems.length > 0) {
    console.error(`dist/cli/cli.cjs ${problems.join("; ")}.`);
    console.error("The CLI must resolve its files from where it runs, not from where it was built.");
    process.exit(1);
}
console.log("dist/cli/cli.cjs contains no build machine paths.");
