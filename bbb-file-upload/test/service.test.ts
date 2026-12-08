import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import pino from "pino";
import { createApp, displayName } from "../src/app.js";
import type { Config } from "../src/config.js";
import {
  LocalStorage,
  StorageError,
  type StorageBackend,
  type StoredFile,
  type StoredRange,
} from "../src/storage.js";
import { loadConfig } from "../src/config.js";
import { validLayout } from "../src/layout.js";
import { detectType, FILE_TYPES } from "../src/types.js";
import { createStorage } from "../src/storage-factory.js";

const meeting = "0123456789012345678901234567890123456789-1";
const png = Buffer.concat([
  Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x48,
    0x44, 0x52,
  ]),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]),
  Buffer.alloc(20),
]);
const config: Config = {
  expressServer: { host: "127.0.0.1", port: 0 },
  storage: { backend: "local", local: { basePath: "" } },
  limits: {
    maxFileSizeKb: 5120,
    maxImageDimensionPx: 4096,
    maxFilesPerMeeting: 1000,
    maxConcurrentUploadsPerUser: 2,
    maxConcurrentUploads: 16,
  },
  rateLimit: { windowInSeconds: 60, maxRequestsPerWindow: 60 },
  log: { level: "silent" },
};

const temporaryDirectories = new Set<string>();

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-"));
  temporaryDirectories.add(directory);
  return directory;
}

test.afterEach(async () => {
  await Promise.all(
    [...temporaryDirectories].map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
  temporaryDirectories.clear();
});

test("recognizes each supported type and rejects a bad signature", () => {
  const samples = new Map<string, Buffer>([
    ["png", png],
    ["jpg", Buffer.from([0xff, 0xd8, 0xff])],
    ["gif", Buffer.from("GIF89a0000")],
    ["webp", Buffer.from("RIFF0000WEBP")],
  ]);
  for (const [extension, head] of samples) {
    const type = FILE_TYPES.find(({ ext }) => ext === extension);
    assert(type);
    assert.equal(type.matches(head), true);
    assert.equal(type.matches(Buffer.from("invalid")), false);
  }
  const fileSamples = new Map<string, Buffer>([
    ["pdf", Buffer.from("%PDF-1.7\n")],
    [
      "mp4",
      Buffer.concat([
        Buffer.from([0, 0, 0, 20]),
        Buffer.from("ftypisom"),
        Buffer.alloc(8),
      ]),
    ],
    ["mp3", Buffer.from([0xff, 0xe2, 0x90])],
    ["7z", Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
    ["rar", Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])],
    ["tar", Buffer.concat([Buffer.alloc(257), Buffer.from("ustar")])],
    ["gz", Buffer.from([0x1f, 0x8b, 0x08])],
    ["bz2", Buffer.from("BZh9")],
    ["xz", Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])],
    ["zst", Buffer.from([0x28, 0xb5, 0x2f, 0xfd])],
    ["zip", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["docx", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["xlsx", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["pptx", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["odt", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["ods", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["odp", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ["txt", Buffer.from("plain UTF-8 text")],
  ]);
  assert.deepEqual(
    [...samples.keys(), ...fileSamples.keys()],
    FILE_TYPES.map(({ ext }) => ext),
  );
  for (const [extension, head] of fileSamples) {
    const type = FILE_TYPES.find(({ ext }) => ext === extension);
    assert(type);
    assert.equal(type.matches(head), true);
    assert.equal(type.matches(Buffer.from([0])), false);
  }
  assert.equal(detectType(png, "photo.png")?.mime, "image/png");
});

test("type rows may omit dimensions and matching extensions win between rows", () => {
  const first = {
    ...FILE_TYPES[0]!,
    ext: "first",
    accepted: ["first"],
    dimensions: undefined,
  };
  const second = {
    ...first,
    ext: "second",
    accepted: ["second"],
  };
  assert.equal(detectType(png, "upload.bin", [first, second]), first);
  assert.equal(detectType(png, "upload.second", [first, second]), second);
  assert.equal(first.dimensions, undefined);
});

test("uploads, reads, and ranges a PNG", async () => {
  const dir = await temporaryDirectory();
  const server = createApp(config, new LocalStorage(dir)).listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;
  const form = new FormData();
  form.append("file", new Blob([png]), "Aula de revisão.png");
  const headers = {
    "Meeting-Id": meeting,
    "User-Id": "user-1",
    "Upload-Groups": "image",
    "Meeting-Quota-Mb": "100",
    "User-Quota-Mb": "25",
    "Quota-User-Id": "a".repeat(64),
  };
  const uploaded = await fetch(`${root}/upload`, {
    method: "POST",
    headers,
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const body = (await uploaded.json()) as { url: string; name: string };
  assert.equal(body.name, "Aula de revisão.png");
  const name = body.url.split("/").pop()!;
  const whole = await fetch(`${root}/files/${meeting}/${name}`);
  assert.equal(whole.status, 200);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), png);
  const range = await fetch(`${root}/files/${meeting}/${name}`, {
    headers: { Range: "bytes=0-7" },
  });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 0-7/${png.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 8));
  assert.deepEqual(
    await readFile(path.join(dir, meeting, "file-uploads", name)),
    png,
  );
  server.close();
});

test("rejects malformed identity before multipart parsing", async () => {
  const dir = await temporaryDirectory();
  const server = createApp(config, new LocalStorage(dir)).listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address();
  assert(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/upload`, {
    method: "POST",
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { code: "unauthorized" });
  server.close();
});

test("prunes expired rate-limit histories", async () => {
  const dir = await temporaryDirectory();
  const app = createApp(config, new LocalStorage(dir));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  await fetch(`http://127.0.0.1:${address.port}/upload`, {
    method: "POST",
    headers: identityHeaders(),
    body: formFor(png),
  });
  assert.equal(app.locals.uploadMemorySizes().requestHistory, 1);
  await app.locals.pruneUploadMemory(Date.now() + 61_000);
  assert.equal(app.locals.uploadMemorySizes().requestHistory, 0);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("keeps participant usage until stored meeting files are removed", async () => {
  const dir = await temporaryDirectory();
  const storage = new LocalStorage(dir);
  const app = createApp(config, storage);
  await withServer(storage, async (root) => {
    const uploaded = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(png),
    });
    assert.equal(uploaded.status, 201);
  }, {}, app);
  assert.equal(app.locals.uploadMemorySizes().participantUsage, 1);
  await app.locals.pruneUploadMemory();
  assert.equal(app.locals.uploadMemorySizes().participantUsage, 1);
  await rm(path.join(dir, meeting), { recursive: true, force: true });
  await app.locals.pruneUploadMemory();
  assert.equal(app.locals.uploadMemorySizes().participantUsage, 0);
});

async function withServer<T>(
  backend: StorageBackend,
  run: (root: string) => Promise<T>,
  overrides: Partial<Config["limits"]> = {},
  existingApp?: ReturnType<typeof createApp>,
) {
  const testConfig = { ...config, limits: { ...config.limits, ...overrides } };
  const server = (existingApp ?? createApp(testConfig, backend)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
const identityHeaders = (extra: Record<string, string> = {}) => ({
  "Meeting-Id": meeting,
  "User-Id": "user-1",
  "Upload-Groups": "image",
  "Meeting-Quota-Mb": "100",
  "User-Quota-Mb": "25",
  "Quota-User-Id": "a".repeat(64),
  ...extra,
});
const formFor = (body: Buffer, name = "one.png") => {
  const form = new FormData();
  form.append("file", new Blob([body]), name);
  return form;
};

test("accepts file signatures, preserves type precedence, and serves files as attachments", async () => {
  const mp4 = (brand: string) =>
    Buffer.concat([
      Buffer.from([0, 0, 0, 20]),
      Buffer.from("ftyp"),
      Buffer.from(brand),
      Buffer.alloc(8),
    ]);
  const tar = Buffer.alloc(512);
  tar.write("ustar", 257);
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);
  const samples: [string, Buffer, string][] = [
    ["pdf", Buffer.from("%PDF-1.7\n"), "application/pdf"],
    ["mp4", mp4("isom"), "video/mp4"],
    ["mp3", Buffer.from([0xff, 0xe2, 0x90]), "audio/mpeg"],
    [
      "7z",
      Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
      "application/x-7z-compressed",
    ],
    [
      "rar",
      Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]),
      "application/vnd.rar",
    ],
    ["tar", tar, "application/x-tar"],
    ["gz", Buffer.from([0x1f, 0x8b, 0x08]), "application/gzip"],
    ["bz2", Buffer.from("BZh9"), "application/x-bzip2"],
    [
      "xz",
      Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]),
      "application/x-xz",
    ],
    [
      "zst",
      Buffer.from([0x28, 0xb5, 0x2f, 0xfd]),
      "application/zstd",
    ],
    ["zip", zip, "application/zip"],
    [
      "docx",
      zip,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "xlsx",
      zip,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    [
      "pptx",
      zip,
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
    ["odt", zip, "application/vnd.oasis.opendocument.text"],
    ["ods", zip, "application/vnd.oasis.opendocument.spreadsheet"],
    ["odp", zip, "application/vnd.oasis.opendocument.presentation"],
    [
      "txt",
      Buffer.from("plain UTF-8 text"),
      "text/plain; charset=utf-8",
    ],
  ];
  assert.deepEqual(
    FILE_TYPES.filter(({ group }) => group === "file").map(({ ext }) => ext),
    samples.map(([ext]) => ext),
  );
  for (const brand of [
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
  ]) {
    assert.equal(detectType(mp4(brand), "video.mp4")?.mime, "video/mp4");
  }
  for (const header of [
    [0x49, 0x44, 0x33],
    [0xff, 0xfb, 0x90],
    [0xff, 0xe2, 0x90],
    [0xff, 0xe3, 0x90],
  ]) {
    assert.equal(
      detectType(Buffer.from(header), "audio.mp3")?.mime,
      "audio/mpeg",
    );
  }
  for (const version of [0x00, 0x01]) {
    assert.equal(
      detectType(
        Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, version]),
        "archive.rar",
      )?.mime,
      "application/vnd.rar",
    );
  }
  for (const body of [mp4("heic"), mp4("qt  "), mp4("3gp4")]) {
    assert.equal(detectType(body, "video.mp4"), undefined);
  }
  for (const header of [
    [0xff, 0xea, 0x90],
    [0xff, 0xf9, 0x90],
    [0xff, 0xfb, 0x00],
    [0xff, 0xfb, 0xf0],
    [0xff, 0xfb, 0x0c],
  ]) {
    assert.equal(detectType(Buffer.from(header), "audio.mp3"), undefined);
  }
  assert.equal(
    FILE_TYPES.find(({ ext }) => ext === "pdf")?.matches(Buffer.from("%PDF")),
    false,
  );
  assert.equal(
    detectType(Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]), "bom.txt")?.mime,
    "text/plain; charset=utf-8",
  );
  assert.equal(
    detectType(
      Buffer.from("name,city\nAna,Rio\n", "ascii"),
      "plain.csv",
    )?.mime,
    "text/plain; charset=utf-8",
  );
  assert.equal(
    detectType(
      Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x2c, 0xe9]),
      "accent.csv",
    ),
    undefined,
  );

  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const upload = (body: Buffer, name: string, groups = "file") =>
      fetch(`${root}/upload`, {
        method: "POST",
        headers: identityHeaders({ "Upload-Groups": groups }),
        body: formFor(body, name),
      });
    for (const [ext, body, mime] of samples) {
      const response = await upload(body, `sample.${ext}`);
      assert.equal(response.status, 201, ext);
      const uploaded = (await response.json()) as {
        url: string;
        name: string;
        mime: string;
      };
      assert.equal(uploaded.mime, mime, ext);
      const stored = uploaded.url.split("/").pop()!;
      const read = await fetch(`${root}/files/${meeting}/${stored}`);
      assert.equal(read.status, 200, ext);
      assert.equal(read.headers.get("content-type"), mime, ext);
      assert.equal(read.headers.get("content-disposition"), "attachment", ext);
    }
    for (const [name, body, expected, mime] of [
      [
        "relatorio.docx",
        zip,
        "relatorio.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ],
      ["dados", zip, "dados.zip", "application/zip"],
      [
        "config.yml",
        Buffer.from("enabled: true\n"),
        "config.yml",
        "text/plain; charset=utf-8",
      ],
      [
        "page.html",
        Buffer.from("<p>text</p>"),
        "page.html.txt",
        "text/plain; charset=utf-8",
      ],
      ["macro.docm", zip, "macro.docm.zip", "application/zip"],
      ["planilha.xlsm", zip, "planilha.xlsm.zip", "application/zip"],
      ["app.jar", zip, "app.jar.zip", "application/zip"],
      [
        "page.html",
        Buffer.from("%PDF-1.7\n"),
        "page.html.pdf",
        "application/pdf",
      ],
    ] as const) {
      const response = await upload(body, name);
      assert.equal(response.status, 201, name);
      const uploaded = (await response.json()) as {
        name: string;
        mime: string;
      };
      assert.equal(uploaded.name, expected);
      assert.equal(uploaded.mime, mime);
    }
    let response = await upload(
      Buffer.from('{"enabled":true}\n'),
      "config.json",
    );
    assert.equal(response.status, 201);
    const json = (await response.json()) as { url: string };
    const jsonRead = await fetch(
      `${root}/files/${meeting}/${json.url.split("/").pop()}`,
    );
    assert.equal(
      jsonRead.headers.get("content-type"),
      "text/plain; charset=utf-8",
    );
    assert.equal(jsonRead.headers.get("content-disposition"), "attachment");
    for (const [name, body] of [
      ["nul.txt", Buffer.from([0x61, 0x00, 0x62])],
      ["invalid.txt", Buffer.from([0xc3, 0x28])],
      ["utf16.txt", Buffer.from([0xff, 0xfe, 0x61, 0x00])],
      [
        "accent.csv",
        Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x2c, 0xe9]),
      ],
      ["bad.pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00])],
      ["heic.mp4", mp4("heic")],
      ["quicktime.mp4", mp4("qt  ")],
      ["phone.3gp", mp4("3gp4")],
      ["reserved-version.mp3", Buffer.from([0xff, 0xea, 0x90])],
      ["reserved-layer.mp3", Buffer.from([0xff, 0xf9, 0x90])],
      ["free-bitrate.mp3", Buffer.from([0xff, 0xfb, 0x00])],
      ["bad-bitrate.mp3", Buffer.from([0xff, 0xfb, 0xf0])],
      ["reserved-sample-rate.mp3", Buffer.from([0xff, 0xfb, 0x0c])],
      ["program.exe", Buffer.from([0x4d, 0x5a, 0x00, 0x00])],
      ["legacy.doc", Buffer.from([0xd0, 0xcf, 0x11, 0xe0])],
    ] as const) {
      const rejected = await upload(body, name);
      assert.equal(rejected.status, 415, name);
    }
    response = await upload(Buffer.from("%PDF-1.7\n"), "document.pdf", "image");
    assert.equal(response.status, 415);
    response = await upload(png, "photo.png", "image");
    assert.equal(response.status, 201);
    const image = (await response.json()) as { url: string };
    const imageRead = await fetch(
      `${root}/files/${meeting}/${image.url.split("/").pop()}`,
    );
    assert.equal(imageRead.headers.get("content-disposition"), "inline");
  });
});

test("enforces the storage layout for every backend call", async () => {
  const dir = await temporaryDirectory();
  const storage = new LocalStorage(dir);
  const name = "123e4567-e89b-42d3-a456-426614174000.png";
  assert.equal(validLayout(meeting, name), true);
  assert.equal(validLayout("../meeting", name), false);
  assert.equal(validLayout(meeting, "../file.png"), false);
  await assert.rejects(
    storage.put("../meeting", name, png, "image/png"),
    StorageError,
  );
  await assert.rejects(storage.get(meeting, "../file.png"), StorageError);
  await assert.rejects(storage.list("../meeting"), StorageError);
});

test("the address shape follows the G5 table", () => {
  const acceptedName = "0f8fad5b-d9cb-469f-a165-70867728950e.png";
  assert(validLayout("meeting-1", acceptedName));
  for (const invalidName of [
    "0F8FAD5B-D9CB-469F-A165-70867728950E.png",
    "0f8fad5b-d9cb-469f-a165-70867728950.png",
    "0f8fad5b-d9cb-469f-a165-70867728950g.png",
    "0f8fad5b-d9cb-469f-a165-70867728950e.p",
    "0f8fad5b-d9cb-469f-a165-70867728950e.abcdef",
    `${acceptedName}?query`,
    `${acceptedName}#fragment`,
    `${acceptedName} `,
    `${acceptedName}\t`,
    `${acceptedName}\n`,
  ]) {
    assert.equal(validLayout("meeting-1", invalidName), false);
  }
  for (const invalidMeeting of ["other/meeting", "../meeting", " meeting", "meeting\n", "https://host", "data:"]) {
    assert.equal(validLayout(invalidMeeting, acceptedName), false);
  }
});

test("derives valid stored extensions from the file type table", () => {
  const tableOnly = { ...FILE_TYPES[0]!, ext: "abc", accepted: ["abc"] };
  FILE_TYPES.push(tableOnly);
  try {
    assert.equal(
      validLayout(
        "meeting-Outside-The-Legacy-Shape",
        "123e4567-e89b-42d3-a456-426614174000.abc",
      ),
      true,
    );
    assert.equal(
      validLayout(
        "meeting-Outside-The-Legacy-Shape",
        "123e4567-e89b-42d3-a456-426614174000.zzz",
      ),
      false,
    );
  } finally {
    FILE_TYPES.pop();
  }
});

test("health identifies the selected backend and hides Express", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const response = await fetch(`${root}/health`);
    assert.deepEqual(await response.json(), { status: "ok", backend: "local" });
    assert.equal(response.headers.has("x-powered-by"), false);
  });
});

test("selects storage backends by name and rejects unknown names", () => {
  assert.equal(
    createStorage({
      ...config,
      storage: { backend: "local", local: { basePath: "/tmp" } },
    }).kind,
    "local",
  );
  assert.throws(
    () =>
      createStorage({
        ...config,
        storage: { backend: "missing", local: { basePath: "/tmp" } },
      }),
    /Unknown storage backend: missing/,
  );
});

test("rejects every malformed identity field before reading a file", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const invalid = [
      { "Meeting-Id": "bad meeting" },
      { "User-Id": "bad user" },
      { "Upload-Groups": "video" },
      { "Meeting-Quota-Mb": "0" },
      { "User-Quota-Mb": "1.5" },
      { "Quota-User-Id": "A".repeat(64) },
    ];
    for (const patch of invalid) {
      const response = await fetch(`${root}/upload`, {
        method: "POST",
        headers: identityHeaders(patch),
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { code: "unauthorized" });
    }
  });
});

test("rejects content signatures, groups, and oversized dimensions", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    let response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(Buffer.from("not an image")),
    });
    assert.equal(response.status, 415);
    assert.deepEqual(await response.json(), { code: "unsupported_file_type" });
    response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders({ "Upload-Groups": "file" }),
      body: formFor(png),
    });
    assert.equal(response.status, 415);
    const wide = Buffer.from(png);
    wide.writeUInt32BE(4097, 16);
    response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(wide),
    });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), {
      code: "image_dimensions_exceed_maximum",
      maxWidth: 4096,
      maxHeight: 4096,
      sentWidth: 4097,
      sentHeight: 1,
    });
  });
});

test("normalizes display names without trusting the declared extension", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(png, "folder/page.html"),
    });
    assert.equal(response.status, 201);
    assert.equal(((await response.json()) as { name: string }).name, "page.html.png");
  });
});

test("applies every display-name normalization rule", () => {
  const cases = [
    [" .png ", "file.png"],
    ["a\\Aula.png", "Aula.png"],
    ["PHOTO.PNG", "PHOTO.PNG"],
    ["", "file.png"],
    [`${"a".repeat(300)}.txt`, `${"a".repeat(251)}.png`],
  ];
  for (const [input, expected] of cases) {
    assert.equal(displayName(input, ["png"], "png"), expected);
  }
});

test("removes control characters from display names", () => {
  assert.equal(displayName(" control\u0000.png ", ["png"], "png"), "control.png");
});

test("serves all supported byte range forms and rejects invalid ranges", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const uploaded = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(png),
    });
    const body = (await uploaded.json()) as { url: string };
    const fileUrl = `${root}/files/${meeting}/${body.url.split("/").pop()}`;
    for (const [range, start, end] of [
      ["bytes=0-7", 0, 7],
      ["bytes=8-", 8, png.length - 1],
      ["bytes=-8", png.length - 8, png.length - 1],
    ] as const) {
      const response = await fetch(fileUrl, { headers: { Range: range } });
      assert.equal(response.status, 206);
      assert.equal(
        response.headers.get("content-range"),
        `bytes ${start}-${end}/${png.length}`,
      );
      assert.equal((await response.arrayBuffer()).byteLength, end - start + 1);
    }
    for (const range of [
      "items=0-1",
      "bytes=0-1,3-4",
      `bytes=${png.length}-`,
    ]) {
      const response = await fetch(fileUrl, { headers: { Range: range } });
      assert.equal(response.status, 416);
      assert.equal(
        response.headers.get("content-range"),
        `bytes */${png.length}`,
      );
      assert.deepEqual(await response.json(), {
        code: "range_not_satisfiable",
      });
    }
  });
});

test("returns no-store errors for invalid and missing read paths", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    let response = await fetch(`${root}/files/bad/nope.png`);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    response = await fetch(
      `${root}/files/${meeting}/123e4567-e89b-42d3-a456-426614174000.png`,
    );
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { code: "not_found" });
  });
});

class FailingStorage implements StorageBackend {
  readonly kind = "failing";
  async put(): Promise<void> {
    throw new StorageError("put");
  }
  async list(): Promise<{ name: string; size: number }[]> {
    throw new StorageError("list");
  }
  async get(): Promise<StoredFile | null> {
    throw new StorageError("get");
  }
  async getSize(): Promise<number | null> {
    throw new StorageError("size");
  }
  async getRange(): Promise<StoredRange | null> {
    throw new StorageError("range");
  }
}
test("translates backend failures without exposing internals", async () => {
  await withServer(new FailingStorage(), async (root) => {
    let response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders(),
      body: formFor(png),
    });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: "storage_failed" });
    response = await fetch(
      `${root}/files/${meeting}/123e4567-e89b-42d3-a456-426614174000.png`,
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: "storage_failed" });
  });
});

test("applies meeting and file-count quotas", async () => {
  for (const [headers, limits, code] of [
    [{ "Meeting-Quota-Mb": "1" }, {}, "meeting_quota_exceeded"],
    [{}, { maxFilesPerMeeting: 0 }, "meeting_file_limit_exceeded"],
  ] as const) {
    const dir = await temporaryDirectory();
    if (code === "meeting_quota_exceeded") {
      await new LocalStorage(dir).put(
        meeting,
        "123e4567-e89b-42d3-a456-426614174000.png",
        Buffer.alloc(1024 * 1024),
        "image/png",
      );
    }
    await withServer(
      new LocalStorage(dir),
      async (root) => {
        const response = await fetch(`${root}/upload`, {
          method: "POST",
          headers: identityHeaders(headers),
          body: formFor(png),
        });
        assert.equal(response.status, 413);
        assert.deepEqual(await response.json(), { code });
      },
      limits,
    );
  }
});

test("tracks participant quota across uploads", async () => {
  const dir = await temporaryDirectory();
  await withServer(new LocalStorage(dir), async (root) => {
    const oneMegabyte = Buffer.alloc(1024 * 1024);
    png.copy(oneMegabyte);
    let response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders({ "User-Quota-Mb": "1" }),
      body: formFor(oneMegabyte),
    });
    assert.equal(response.status, 201);
    response = await fetch(`${root}/upload`, {
      method: "POST",
      headers: identityHeaders({ "User-Quota-Mb": "1" }),
      body: formFor(png),
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { code: "user_quota_exceeded" });
  });
});

test("the packaged config keeps the directory name out of public keys", () => {
  const loaded = loadConfig([
    path.resolve(import.meta.dirname, "../config/default.yml"),
  ]);
  assert.equal("basePath" in loaded.storage, false);
  assert.equal("uploadsDirName" in loaded.storage, false);
  assert.equal(loaded.storage.local.basePath, "/var/bigbluebutton");
});

test("rejects every invalid numeric configuration key after overrides", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "config.yml");
  const cases = [
    ["expressServer", "port", 0],
    ["limits", "maxFileSizeKb", "many"],
    ["limits", "maxImageDimensionPx", null],
    ["limits", "maxFilesPerMeeting", -1],
    ["limits", "maxConcurrentUploadsPerUser", 1.5],
    ["limits", "maxConcurrentUploads", Number.MAX_SAFE_INTEGER + 1],
    ["rateLimit", "windowInSeconds", 0],
    ["rateLimit", "maxRequestsPerWindow", Number.NaN],
  ] as const;
  for (const [section, key, value] of cases) {
    const injected = structuredClone(config) as unknown as Record<string, Record<string, unknown>>;
    injected.expressServer!.port = 8094;
    injected[section]![key] = value;
    await writeFile(file, JSON.stringify(injected));
    assert.throws(() => loadConfig([file]), new RegExp(`${section}\\.${key}`));
  }
});

test("range reads do not leak file descriptors", async () => {
  const dir = await temporaryDirectory();
  try {
    await withServer(new LocalStorage(dir), async (root) => {
      const uploaded = await fetch(`${root}/upload`, {
        method: "POST",
        headers: identityHeaders(),
        body: formFor(png),
      });
      const body = (await uploaded.json()) as { url: string };
      const fileUrl = `${root}/files/${meeting}/${body.url.split("/").pop()}`;
      await (await fetch(fileUrl)).arrayBuffer();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const before = (await import("node:fs/promises")).readdir(
        "/proc/self/fd",
      );
      const baseline = (await before).length;
      for (let index = 0; index < 200; index += 1) {
        const response = await fetch(fileUrl, {
          headers: { Range: "bytes=0-7" },
        });
        assert.equal(response.status, 206);
        await response.arrayBuffer();
      }
      for (let index = 0; index < 50; index += 1) {
        const response = await fetch(fileUrl, {
          headers: { Range: "bytes=9999-" },
        });
        assert.equal(response.status, 416);
        await response.arrayBuffer();
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      const after = await (
        await import("node:fs/promises")
      ).readdir("/proc/self/fd");
      assert.equal(after.length, baseline);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("multipart and routing failures are JSON no-store errors", async () => {
  const dir = await temporaryDirectory();
  try {
    await withServer(new LocalStorage(dir), async (root) => {
      for (const request of [
        new Request(`${root}/upload`, {
          method: "POST",
          headers: identityHeaders({ "Content-Type": "multipart/form-data" }),
          body: "broken",
        }),
        new Request(`${root}/upload`, {
          method: "POST",
          headers: identityHeaders({
            "Content-Type": "multipart/form-data; boundary=x",
          }),
          body: '--x\r\nContent-Disposition: form-data; name="file"; filename="x.png"\r\n\r\nbroken',
        }),
      ]) {
        const response = await fetch(request);
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { code: "invalid_upload" });
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
      const missing = await fetch(`${root}/missing`);
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), { code: "not_found" });
      assert.equal(missing.headers.get("cache-control"), "no-store");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("request and storage failures are logged without query strings", async () => {
  const lines: string[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(chunk);
    },
  };
  const logger = pino({ level: "info" }, destination);
  const backend = new FailingStorage();
  const server = createApp(config, backend, logger).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;
  const name = "123e4567-e89b-42d3-a456-426614174000.png";
  const response = await fetch(`${root}/files/${meeting}/${name}?token=secret`);
  assert.equal(response.status, 500);
  await response.arrayBuffer();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const records = lines.map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  );
  assert(
    records.some((record) => record.msg === `GET /files/${meeting}/${name}`),
  );
  assert(
    records.some((record) => record.msg === "storage failure" && record.err),
  );
  assert.equal(lines.join("").includes("secret"), false);
});
