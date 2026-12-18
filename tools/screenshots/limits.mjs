// The catalog's rules for listing screenshots (release-checklist.md) and a dependency-free checker for them.

export const LIMITS = {
  minWidth: 1280,
  minHeight: 800,
  maxFileBytes: 1536 * 1024,
  maxFiles: 6,
  maxTotalBytes: 8 * 1024 * 1024,
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** { width, height } from the IHDR chunk, which always follows the 8-byte signature. Throws when it is not a PNG. */
export function readPngSize(buffer) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buffer.toString('latin1', 12, 16) !== 'IHDR'
  ) {
    throw new Error('not a PNG file');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** files: [{ name, bytes: Buffer }] → { problems: string[], rows: [{ name, width, height, size }] }. */
export function checkImages(files, limits = LIMITS) {
  const problems = [];
  const rows = [];
  let total = 0;
  for (const { name, bytes } of files) {
    total += bytes.length;
    let size = { width: 0, height: 0 };
    try {
      size = readPngSize(bytes);
    } catch {
      problems.push(`${name}: not a PNG file`);
    }
    rows.push({ name, ...size, size: bytes.length });
    if (size.width && (size.width < limits.minWidth || size.height < limits.minHeight)) {
      problems.push(`${name}: ${size.width}×${size.height} is smaller than ${limits.minWidth}×${limits.minHeight}`);
    }
    if (bytes.length > limits.maxFileBytes) {
      problems.push(`${name}: ${kb(bytes.length)} KB is over ${kb(limits.maxFileBytes)} KB`);
    }
  }
  if (files.length > limits.maxFiles) {
    problems.push(`${files.length} screenshots, at most ${limits.maxFiles} are allowed`);
  }
  if (total > limits.maxTotalBytes) {
    problems.push(`${kb(total)} KB in total is over ${kb(limits.maxTotalBytes)} KB`);
  }
  return { problems, rows };
}

export const kb = (bytes) => Math.round(bytes / 1024);
