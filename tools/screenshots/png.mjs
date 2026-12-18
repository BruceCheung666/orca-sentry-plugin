// PNG cropping to the top-left corner without decoding pixels (zlib + chunk bookkeeping only).
// Why this works: every PNG scanline filter (None/Sub/Up/Average/Paeth) predicts a byte from bytes to its left and in the
// row above, so the first `width` pixels of the first `height` rows keep their filtered bytes unchanged when the rest is cut.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { readPngSize } from './limits.mjs';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }; // by colour type; palette images (3) would need their PLTE chunk, not supported

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** The first `width`×`height` pixels of a PNG as a new PNG. Needs 8-bit, non-interlaced data and a source at least that big. */
export function cropTopLeft(png, width, height) {
  const size = readPngSize(png);
  if (width > size.width || height > size.height) {
    throw new Error(`cannot crop ${size.width}×${size.height} to ${width}×${height}`);
  }
  const header = Buffer.from(png.subarray(16, 29)); // IHDR data: width, height, depth, colour type, compression, filter, interlace
  const [depth, colorType, , , interlace] = header.subarray(8);
  if (depth !== 8 || interlace !== 0 || !CHANNELS[colorType]) {
    throw new Error('only 8-bit non-interlaced PNGs can be cropped');
  }
  const idat = [];
  for (let at = 8; at + 12 <= png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') {
      idat.push(png.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bytesPerPixel = CHANNELS[colorType];
  const sourceRow = 1 + size.width * bytesPerPixel;
  const keep = 1 + width * bytesPerPixel;
  const rows = Buffer.alloc(keep * height);
  for (let y = 0; y < height; y++) {
    raw.copy(rows, y * keep, y * sourceRow, y * sourceRow + keep);
  }
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
