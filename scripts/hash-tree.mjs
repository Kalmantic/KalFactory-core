import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function hashTree(root) {
  const files = [];
  function visit(directory, prefix) {
    for (const name of readdirSync(directory).sort()) {
      const relative = path.posix.join(prefix, name);
      const absolute = path.join(directory, name);
      const stat = lstatSync(absolute);
      if (stat.isDirectory()) visit(absolute, relative);
      else if (stat.isFile()) files.push(relative);
      else throw new Error(`Unsupported tree entry: ${relative}`);
    }
  }
  visit(root, "");
  const hash = createHash("sha256");
  for (const relative of files) {
    const bytes = readFileSync(path.join(root, relative));
    hash.update(JSON.stringify([relative, bytes.length]));
    hash.update("\0");
    hash.update(bytes);
  }
  return hash.digest("hex");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/hash-tree.mjs <directory>");
  console.log(hashTree(process.argv[2]));
}
