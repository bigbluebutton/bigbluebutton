export interface FileType {
  mime: string;
  ext: string;
  accepted: string[];
  group: "image" | "file";
  matches(head: Buffer): boolean;
  dimensions?(head: Buffer): { width: number; height: number } | null;
  disposition: "inline" | "attachment";
}
const u16be = (b: Buffer, o: number) =>
  b.length >= o + 2 ? b.readUInt16BE(o) : 0;
const u32be = (b: Buffer, o: number) =>
  b.length >= o + 4 ? b.readUInt32BE(o) : 0;
function jpegDimensions(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xc3)
      return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    i += 2 + u16be(b, i + 2);
  }
  return null;
}
function webpDimensions(b: Buffer): { width: number; height: number } | null {
  const kind = b.subarray(12, 16).toString();
  if (kind === "VP8X" && b.length >= 30)
    return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (kind === "VP8 " && b.length >= 30)
    return {
      width: b.readUInt16LE(26) & 0x3fff,
      height: b.readUInt16LE(28) & 0x3fff,
    };
  if (kind === "VP8L" && b.length >= 25) {
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}
export const FILE_TYPES: FileType[] = [
  {
    mime: "image/png",
    ext: "png",
    accepted: ["png"],
    group: "image",
    matches: (b) =>
      b
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    dimensions: (b) =>
      b.length >= 24 ? { width: u32be(b, 16), height: u32be(b, 20) } : null,
    disposition: "inline",
  },
  {
    mime: "image/jpeg",
    ext: "jpg",
    accepted: ["jpg", "jpeg"],
    group: "image",
    matches: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
    dimensions: jpegDimensions,
    disposition: "inline",
  },
  {
    mime: "image/gif",
    ext: "gif",
    accepted: ["gif"],
    group: "image",
    matches: (b) => ["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString()),
    dimensions: (b) =>
      b.length >= 10
        ? { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
        : null,
    disposition: "inline",
  },
  {
    mime: "image/webp",
    ext: "webp",
    accepted: ["webp"],
    group: "image",
    matches: (b) =>
      b.subarray(0, 4).toString() === "RIFF" &&
      b.subarray(8, 12).toString() === "WEBP",
    dimensions: webpDimensions,
    disposition: "inline",
  },
];
export function detectType(
  body: Buffer,
  declaredName: string,
  types = FILE_TYPES,
): FileType | undefined {
  const matches = types.filter((t) => t.matches(body));
  const ext = declaredName.split(".").pop()?.toLowerCase();
  return matches.find((t) => ext && t.accepted.includes(ext)) || matches[0];
}
