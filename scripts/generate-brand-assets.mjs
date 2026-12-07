import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mark = JSON.parse(
  await readFile(path.join(root, "packages/app/assets/brand/kal-factory.json"), "utf8"),
);
const check = process.argv.includes("--check");
let count = 0;
async function emit(relative, bytes) {
  const destination = path.join(root, relative);
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (check)
    assert.deepEqual(
      await readFile(destination),
      data,
      `${relative} differs from the shared KalFactory mark`,
    );
  else {
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, data);
  }
  count++;
}
function svg({ light = false, tile = true, square = false, monochrome = false, dev = false } = {}) {
  const bg = light ? mark.paper : mark.ink;
  let fg = light ? mark.ink : mark.paper;
  if (monochrome) fg = "#ffffff";
  const accent = monochrome || light ? fg : mark.accent;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 32 32"><title>KalFactory</title>${tile ? `<rect width="32" height="32" rx="${square ? 0 : 7}" fill="${bg}"/>` : ""}<g transform="translate(4 4)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${mark.outline}" stroke="${fg}" stroke-width="2.8"/><path d="${mark.monogram}" stroke="${accent}" stroke-width="2.8"/></g>${dev ? `<circle cx="26" cy="6" r="3.5" fill="${mark.accent}" stroke="${mark.ink}" stroke-width="1"/>` : ""}</svg>` +
    "\n"
  );
}
const image = (source, size) => sharp(Buffer.from(source)).resize(size, size).png().toBuffer();
const icon = svg(),
  flat = svg({ square: true }),
  foreground = svg({ tile: false }),
  notification = svg({ tile: false, monochrome: true });
await emit("packages/desktop/assets/icon.svg", icon);
await emit("packages/desktop/assets/icon.png", await image(icon, 512));
await emit("packages/desktop/assets/icon-dev.png", await image(svg({ dev: true }), 512));
await emit("packages/app/assets/images/icon.png", await image(flat, 1024));
await emit("packages/app/assets/images/android-icon-foreground.png", await image(foreground, 1024));
await emit("packages/app/assets/images/splash-icon.png", await image(foreground, 1024));
await emit("packages/app/assets/images/notification-icon.png", await image(notification, 96));
for (const state of ["", "-running", "-attention"])
  for (const scheme of ["light", "dark"]) {
    const source = svg({ light: scheme === "light" });
    const name = `favicon-${scheme}${state}`;
    await emit(`packages/app/public/${name}.svg`, source);
    await emit(`packages/app/assets/images/${name}.svg`, source);
    await emit(`packages/app/assets/images/${name}.png`, await image(source, 64));
  }
await emit("packages/app/public/favicon.svg", icon);
for (const target of ["packages/app/public/favicon.png", "packages/app/assets/images/favicon.png"])
  await emit(target, await image(icon, 64));
for (const [name, size] of [
  ["pwa-icon-192.png", 192],
  ["pwa-icon-512.png", 512],
  ["apple-touch-icon.png", 180],
])
  await emit(`packages/app/public/${name}`, await image(flat, size));

// Modern ICNS and ICO containers store the original PNG representations. Avoid
// platform fonts and external converters so every platform uses the same geometry.
const icnsParts = [];
for (const [type, size] of [
  ["icp4", 16],
  ["icp5", 32],
  ["icp6", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
]) {
  const png = await image(icon, size),
    header = Buffer.alloc(8);
  header.write(type, 0, "ascii");
  header.writeUInt32BE(png.length + 8, 4);
  icnsParts.push(header, png);
}
const icnsHeader = Buffer.alloc(8);
icnsHeader.write("icns", 0, "ascii");
icnsHeader.writeUInt32BE(8 + icnsParts.reduce((n, b) => n + b.length, 0), 4);
await emit("packages/desktop/assets/icon.icns", Buffer.concat([icnsHeader, ...icnsParts]));
const sizes = [16, 32, 48, 64, 128, 256],
  icoHeader = Buffer.alloc(6),
  icoEntries = [],
  icoImages = [];
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(sizes.length, 4);
let offset = 6 + sizes.length * 16;
for (const size of sizes) {
  const png = await image(icon, size),
    entry = Buffer.alloc(16);
  entry[0] = entry[1] = size === 256 ? 0 : size;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(offset, 12);
  icoEntries.push(entry);
  icoImages.push(png);
  offset += png.length;
}
await emit(
  "packages/desktop/assets/icon.ico",
  Buffer.concat([icoHeader, ...icoEntries, ...icoImages]),
);
console.log(
  `${check ? "Verified" : "Generated"} ${count} KalFactory icon assets from the shared vector mark.`,
);
