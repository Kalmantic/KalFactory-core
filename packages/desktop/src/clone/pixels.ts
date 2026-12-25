import { inflateSync } from "node:zlib";

interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const diagonal = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= diagonal) return left;
  if (upDistance <= diagonal) return up;
  return upLeft;
}

function bytesPerPixel(colorType: number): number {
  if (colorType === 2) return 3;
  if (colorType === 6) return 4;
  return 0;
}

function unfilter(filter: number, row: Uint8Array, previous: Uint8Array, bpp: number): void {
  for (let index = 0; index < row.length; index += 1) {
    const left = index >= bpp ? row[index - bpp]! : 0;
    const up = previous[index] ?? 0;
    const upLeft = index >= bpp ? (previous[index - bpp] ?? 0) : 0;
    const value = row[index] ?? 0;
    if (filter === 1) row[index] = (value + left) & 255;
    else if (filter === 2) row[index] = (value + up) & 255;
    else if (filter === 3) row[index] = (value + Math.floor((left + up) / 2)) & 255;
    else if (filter === 4) row[index] = (value + paeth(left, up, upLeft)) & 255;
  }
}

/** Mean channel difference from 0 to 1. Both images are Playwright-style PNGs. */
export function pixelDelta(left: Buffer, right: Buffer): number | null {
  const a = decodePng(left);
  const b = decodePng(right);
  if (!a || !b || a.width !== b.width || a.height !== b.height) return null;
  const stride = Math.max(1, Math.floor((a.width * a.height) / 4000));
  let total = 0;
  let count = 0;
  const channels = Math.min(a.data.length, b.data.length);
  for (let index = 0; index < channels; index += stride) {
    total += Math.abs((a.data[index] ?? 0) - (b.data[index] ?? 0)) / 255;
    count += 1;
  }
  if (count === 0) return null;
  return total / count;
}

export function decodePng(png: Buffer): Raster | null {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return null;
  let width = 0;
  let height = 0;
  let bpp = 0;
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > png.length) return null;
    if (type === "IHDR") {
      width = png.readUInt32BE(start);
      height = png.readUInt32BE(start + 4);
      bpp = bytesPerPixel(png[start + 9] ?? 0);
      if (png[start + 8] !== 8 || bpp === 0) return null;
    } else if (type === "IDAT") {
      idat.push(png.subarray(start, end));
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }
  if (width === 0 || height === 0 || idat.length === 0) return null;
  const inflated = inflateSync(Buffer.concat(idat));
  const rowLength = width * bpp;
  const data = new Uint8Array(width * height * bpp);
  let previous = new Uint8Array(rowLength);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[cursor] ?? 0;
    cursor += 1;
    const row = inflated.subarray(cursor, cursor + rowLength);
    cursor += rowLength;
    const current = new Uint8Array(row);
    unfilter(filter, current, previous, bpp);
    data.set(current, y * rowLength);
    previous = current;
  }
  return { width, height, data };
}
