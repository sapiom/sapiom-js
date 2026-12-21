#!/usr/bin/env node
// Prints, one per line, every workspace package whose `engines.node` admits Node 18,
// so CI tests each package on the oldest Node it claims.
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../packages/", import.meta.url);
const names = [];
for (const dir of readdirSync(root)) {
  let pkg;
  try {
    pkg = JSON.parse(
      readFileSync(new URL(`${dir}/package.json`, root), "utf8"),
    );
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  const range = pkg.engines?.node;
  if (range === undefined) continue;
  const floor = /^>=\s*(\d+)(\.\d+){0,2}$/.exec(range.trim());
  if (!floor) {
    throw new Error(`${pkg.name}: unsupported engines.node "${range}"`);
  }
  if (Number(floor[1]) <= 18) names.push(pkg.name);
}
if (names.length === 0) throw new Error("no package declares Node 18");
console.log(names.sort().join("\n"));
