import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "esbuild";

const ASSETS = [
  ["APP", "app.js.txt", "js"],
  ["CSS", "app.css.txt", "css"],
  ["ASK", "ask.js.txt", "js"],
  ["FUNNEL_VIEWS", "funnel-views.js.txt", "js"],
];

export async function buildConsole(root) {
  const minified = await Promise.all(ASSETS.map(async ([name, file, loader]) => {
    const source = readFileSync(join(root, "console/client", file), "utf8");
    const { code } = await transform(source, { loader, minify: true, sourcefile: file });
    return [name, file, code];
  }));
  // Keep the readable assets and the regular entry point available for local tools.
  let entry = readFileSync(join(root, "console/src/index.js"), "utf8");
  for (const [name, file, code] of minified) {
    const line = `import ${name} from "../client/${file}";`;
    if (!entry.includes(line)) throw new Error(`Console entry is missing ${file}`);
    entry = entry.replace(line, () => `const ${name} = ${JSON.stringify(code)};`);
  }
  const target = join(root, "console/src/.waggle-console.js");
  const tmp = target + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(tmp, entry, { flag: "wx" });
  try { renameSync(tmp, target); } finally { rmSync(tmp, { force: true }); }
}
