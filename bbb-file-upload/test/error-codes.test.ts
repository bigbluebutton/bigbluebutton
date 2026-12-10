import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import {
  LocalStorage,
  type StorageBackend,
  type StoredFile,
  type StoredRange,
} from "../src/storage.js";

const meetingId = "meeting-errors";
const storedName = "123e4567-e89b-42d3-a456-426614174000.png";
const png = Buffer.concat([
  Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x48,
    0x44, 0x52,
  ]),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]),
  Buffer.alloc(32),
]);
const baseConfig: Config = {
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
const headers = (patch: Record<string, string> = {}) => ({
  "Meeting-Id": meetingId,
  "User-Id": "user-1",
  "Upload-Groups": "image",
  "Meeting-Quota-Mb": "100",
  "User-Quota-Mb": "25",
  "Quota-User-Id": "a".repeat(64),
  ...patch,
});
const form = (body: Buffer, name = "file.png") => {
  const data = new FormData();
  data.append("file", new Blob([body]), name);
  return data;
};

async function serverFor(backend: StorageBackend, config = baseConfig) {
  const server = createApp(config, backend).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    server,
    root: `http://127.0.0.1:${address.port}`,
    port: address.port,
  };
}

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(((await response.json()) as { code: string }).code, code);
}

test("the error table returns JSON with no-store", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-errors-"));
  const backend = new LocalStorage(directory);
  const { server, root } = await serverFor(backend);
  try {
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: new FormData(),
      }),
      400,
      "no_file",
    );
    for (const body of [
      {
        headers: headers({ "Content-Type": "multipart/form-data" }),
        body: "broken",
      },
      {
        headers: headers({ "Content-Type": "multipart/form-data; boundary=x" }),
        body: "--x\r\n",
      },
    ]) {
      await expectError(
        await fetch(`${root}/upload`, { method: "POST", ...body }),
        400,
        "invalid_upload",
      );
    }
    const twoFiles = form(png);
    twoFiles.append("file", new Blob([png]), "two.png");
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: twoFiles,
      }),
      400,
      "invalid_upload",
    );
    const unexpected = new FormData();
    unexpected.append("wrong", new Blob([png]), "wrong.png");
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: unexpected,
      }),
      400,
      "invalid_upload",
    );
    await expectError(
      await fetch(`${root}/upload`, { method: "POST" }),
      401,
      "unauthorized",
    );
    await expectError(
      await fetch(`${root}/files/${meetingId}/${storedName}`),
      404,
      "not_found",
    );
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: form(Buffer.from("text")),
      }),
      415,
      "unsupported_file_type",
    );
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: form(png.subarray(0, 20)),
      }),
      422,
      "unreadable_dimensions",
    );
    const wide = Buffer.from(png);
    wide.writeUInt32BE(4097, 16);
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers(),
        body: form(wide),
      }),
      422,
      "image_dimensions_exceed_maximum",
    );
    await backend.put(meetingId, storedName, png, "image/png");
    await expectError(
      await fetch(`${root}/files/${meetingId}/${storedName}`, {
        headers: { Range: "bytes=999-" },
      }),
      416,
      "range_not_satisfiable",
    );
    await expectError(await fetch(`${root}/missing`), 404, "not_found");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("size, quota, rate, storage and internal errors use the table", async () => {
  const cases: Array<
    [string, Config, StorageBackend, Record<string, string>, number, string]
  > = [];
  for (const [limit, identity, code] of [
    [{ maxFileSizeKb: 1 }, {}, "file_too_large"],
    [{ maxFilesPerMeeting: 0 }, {}, "meeting_file_limit_exceeded"],
    [{}, { "Meeting-Quota-Mb": "1" }, "meeting_quota_exceeded"],
  ] as const) {
    const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-errors-"));
    const backend = new LocalStorage(directory);
    if (code.includes("quota"))
      await backend.put(
        meetingId,
        storedName,
        Buffer.alloc(1024 * 1024),
        "image/png",
      );
    cases.push([
      directory,
      { ...baseConfig, limits: { ...baseConfig.limits, ...limit } },
      backend,
      identity,
      413,
      code,
    ]);
  }
  const rateDirectory = await mkdtemp(path.join(tmpdir(), "bbb-fu-errors-"));
  cases.push([
    rateDirectory,
    {
      ...baseConfig,
      rateLimit: { windowInSeconds: 60, maxRequestsPerWindow: 0 },
    },
    new LocalStorage(rateDirectory),
    {},
    429,
    "rate_limited",
  ]);
  for (const [directory, config, backend, identity, status, code] of cases) {
    const { server, root } = await serverFor(backend, config);
    try {
      await expectError(
        await fetch(`${root}/upload`, {
          method: "POST",
          headers: headers(identity),
          body: form(
            code === "file_too_large"
              ? Buffer.concat([png, Buffer.alloc(2048)])
              : Buffer.from(png),
          ),
        }),
        status,
        code,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  }

  const userDirectory = await mkdtemp(path.join(tmpdir(), "bbb-fu-errors-"));
  const { server, root } = await serverFor(new LocalStorage(userDirectory));
  try {
    const oneMegabyte = Buffer.alloc(1024 * 1024);
    png.copy(oneMegabyte);
    assert.equal(
      (
        await fetch(`${root}/upload`, {
          method: "POST",
          headers: headers({ "User-Quota-Mb": "1" }),
          body: form(oneMegabyte),
        })
      ).status,
      201,
    );
    await expectError(
      await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers({ "User-Quota-Mb": "1" }),
        body: form(png),
      }),
      413,
      "user_quota_exceeded",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(userDirectory, { recursive: true, force: true });
  }
});

class UnexpectedStorage implements StorageBackend {
  readonly kind = "unexpected";
  async put(): Promise<void> {
    throw new Error("unexpected put");
  }
  async list(): Promise<{ name: string; size: number }[]> {
    return [];
  }
  async get(): Promise<StoredFile | null> {
    throw new Error("unexpected read");
  }
  async getSize(): Promise<number | null> {
    throw new Error("unexpected size");
  }
  async getRange(): Promise<StoredRange | null> {
    throw new Error("unexpected range");
  }
}

test("unexpected errors return internal_error", async () => {
  const { server, root } = await serverFor(new UnexpectedStorage());
  try {
    await expectError(
      await fetch(`${root}/files/${meetingId}/${storedName}`),
      500,
      "internal_error",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a URL decoding failure returns invalid_path", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-errors-"));
  const { server, port } = await serverFor(new LocalStorage(directory));
  try {
    await new Promise<void>((resolve, reject) => {
      http
        .get(
          { host: "127.0.0.1", port, path: `/files/${meetingId}/%` },
          (response) => {
            let body = "";
            response.on("data", (chunk) => {
              body += chunk;
            });
            response.on("end", () => {
              try {
                assert.equal(response.statusCode, 400);
                assert.equal(response.headers["cache-control"], "no-store");
                assert.equal(JSON.parse(body).code, "invalid_path");
                resolve();
              } catch (error) {
                reject(error);
              }
            });
          },
        )
        .on("error", reject);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
