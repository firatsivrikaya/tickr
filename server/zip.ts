import { inflateRawSync } from 'node:zlib';

// The files in a zip archive, by name. Only what Borsa Istanbul's files use: stored or deflated entries, no zip64.
export function unzip(data: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) {
    throw new Error('Not a zip archive');
  }
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(at) !== 0x02014b50) {
      throw new Error('Damaged zip archive');
    }
    const method = data.readUInt16LE(at + 10);
    const size = data.readUInt32LE(at + 20);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    // The local header's own name and extra field can differ in length from the central directory's.
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const body = data.subarray(start, start + size);
    if (method === 0) {
      out.set(name, Buffer.from(body));
    } else if (method === 8) {
      out.set(name, inflateRawSync(body));
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}
