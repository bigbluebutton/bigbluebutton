import { isUtf8 } from "node:buffer";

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
const startsWith = (b: Buffer, signature: number[]) =>
  b.subarray(0, signature.length).equals(Buffer.from(signature));
const mp4Brands = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "dash",
  "mmp4",
  "M4V ",
]);
const zipSignature = (b: Buffer) =>
  startsWith(b, [0x50, 0x4b, 0x03, 0x04]) ||
  startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
const mp3Signature = (b: Buffer) =>
  b.subarray(0, 3).toString() === "ID3" ||
  (b.length >= 3 &&
    b[0] === 0xff &&
    (b[1]! & 0xe0) === 0xe0 &&
    (b[1]! & 0x18) !== 0x08 &&
    (b[1]! & 0x06) === 0x02 &&
    ![0x00, 0xf0].includes(b[2]! & 0xf0) &&
    (b[2]! & 0x0c) !== 0x0c);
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
  {
    mime: "application/pdf",
    ext: "pdf",
    accepted: ["pdf"],
    group: "file",
    matches: (b) => b.subarray(0, 5).toString() === "%PDF-",
    disposition: "attachment",
  },
  {
    mime: "video/mp4",
    ext: "mp4",
    accepted: ["mp4"],
    group: "file",
    matches: (b) =>
      b.subarray(4, 8).toString() === "ftyp" &&
      mp4Brands.has(b.subarray(8, 12).toString()),
    disposition: "attachment",
  },
  {
    mime: "audio/mpeg",
    ext: "mp3",
    accepted: ["mp3"],
    group: "file",
    matches: mp3Signature,
    disposition: "attachment",
  },
  {
    mime: "application/x-7z-compressed",
    ext: "7z",
    accepted: ["7z"],
    group: "file",
    matches: (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
    disposition: "attachment",
  },
  {
    mime: "application/vnd.rar",
    ext: "rar",
    accepted: ["rar"],
    group: "file",
    matches: (b) => startsWith(b, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]),
    disposition: "attachment",
  },
  {
    mime: "application/x-tar",
    ext: "tar",
    accepted: ["tar"],
    group: "file",
    matches: (b) => b.subarray(257, 262).toString() === "ustar",
    disposition: "attachment",
  },
  {
    mime: "application/gzip",
    ext: "gz",
    accepted: ["gz", "tgz"],
    group: "file",
    matches: (b) => startsWith(b, [0x1f, 0x8b, 0x08]),
    disposition: "attachment",
  },
  {
    mime: "application/x-bzip2",
    ext: "bz2",
    accepted: ["bz2", "tbz2"],
    group: "file",
    matches: (b) =>
      b.subarray(0, 3).toString() === "BZh" &&
      b[3] !== undefined &&
      b[3] >= 0x31 &&
      b[3] <= 0x39,
    disposition: "attachment",
  },
  {
    mime: "application/x-xz",
    ext: "xz",
    accepted: ["xz", "txz"],
    group: "file",
    matches: (b) => startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]),
    disposition: "attachment",
  },
  {
    mime: "application/zstd",
    ext: "zst",
    accepted: ["zst", "tzst"],
    group: "file",
    matches: (b) => startsWith(b, [0x28, 0xb5, 0x2f, 0xfd]),
    disposition: "attachment",
  },
  {
    mime: "application/zip",
    ext: "zip",
    accepted: ["zip"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
    accepted: ["docx"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: "xlsx",
    accepted: ["xlsx"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ext: "pptx",
    accepted: ["pptx"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.oasis.opendocument.text",
    ext: "odt",
    accepted: ["odt"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.oasis.opendocument.spreadsheet",
    ext: "ods",
    accepted: ["ods"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "application/vnd.oasis.opendocument.presentation",
    ext: "odp",
    accepted: ["odp"],
    group: "file",
    matches: zipSignature,
    disposition: "attachment",
  },
  {
    mime: "text/plain; charset=utf-8",
    ext: "txt",
    accepted: [
      "txt",
      "md",
      "csv",
      "tsv",
      "json",
      "xml",
      "yml",
      "yaml",
      "ini",
      "conf",
      "cfg",
      "toml",
      "log",
    ],
    group: "file",
    matches: (b) => !b.includes(0x00) && isUtf8(b),
    disposition: "attachment",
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
