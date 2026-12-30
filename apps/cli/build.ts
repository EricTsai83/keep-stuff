// Bundles the CLI into one file, so that installing it brings no dependencies along.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";

const root = import.meta.dirname;
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts"],
  outfile: "dist/keepstuff.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  loader: { ".md": "text" },
  // Read when the CLI runs, so that it always reports the version of the package it is part of.
  external: ["../package.json"],
  metafile: true,
});

/** Their licenses ask for this: the bundle contains copies of these packages. */
const packages = new Set<string>();
for (const { inputs } of Object.values(metafile.outputs)) {
  for (const [path, { bytesInOutput }] of Object.entries(inputs)) {
    const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
    if (folder && bytesInOutput > 0) packages.add(join(root, folder));
  }
}
const notices: string[] = [];
for (const folder of packages) {
  const { name, version } = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
  const files = (await readdir(folder)).filter((file) => /licen[cs]e|notice/i.test(file)).sort();
  if (files.length === 0) throw new Error(`${name} has no license file to pass on`);
  const texts = await Promise.all(files.map((file) => readFile(join(folder, file), "utf8")));
  notices.push(`# ${name} ${version}\n\n${texts.map((text) => text.trim()).join("\n\n")}\n`);
}
await writeFile(join(root, "dist/THIRD_PARTY_LICENSES.txt"), notices.sort().join("\n\n"));
