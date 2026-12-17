import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { LocalStorage, type StorageBackend } from "../src/storage.js";

const meetingId = "meeting-Outside-The-Legacy-Shape";
const fileName = "123e4567-e89b-42d3-a456-426614174000.png";
const png = Buffer.concat([
  Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x48,
    0x44, 0x52,
  ]),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]),
  Buffer.alloc(1024 * 1024),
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

async function withBackend(
  backend: StorageBackend,
  run: (root: string, port: number) => Promise<void>,
) {
  const server = createApp(config, backend).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`, address.port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

for (const createBackend of [
  (directory: string): StorageBackend => new LocalStorage(directory),
]) {
  test("every backend closes descriptors for successful and rejected ranges", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-backend-"));
    try {
      const backend = createBackend(directory);
      await backend.put(meetingId, fileName, png, "image/png");
      await withBackend(backend, async (root) => {
        const url = `${root}/files/${meetingId}/${fileName}`;
        await (
          await fetch(url, { headers: { Range: "bytes=0-99" } })
        ).arrayBuffer();
        await (
          await fetch(url, { headers: { Range: "bytes=9999999-" } })
        ).arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 25));
        const baseline = (await readdir("/proc/self/fd")).length;
        for (let index = 0; index < 200; index += 1) {
          const response = await fetch(url, {
            headers: { Range: "bytes=0-99" },
          });
          assert.equal(response.status, 206);
          await response.arrayBuffer();
        }
        for (let index = 0; index < 50; index += 1) {
          const response = await fetch(url, {
            headers: { Range: "bytes=9999999-" },
          });
          assert.equal(response.status, 416);
          assert.equal(
            response.headers.get("content-range"),
            `bytes */${png.length}`,
          );
          await response.arrayBuffer();
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal((await readdir("/proc/self/fd")).length, baseline);
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("every backend releases a descriptor when the client aborts a download", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-backend-"));
    try {
      const backend = createBackend(directory);
      await backend.put(
        meetingId,
        fileName,
        Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)]),
        "image/png",
      );
      await withBackend(backend, async (_root, port) => {
        const baseline = (await readdir("/proc/self/fd")).length;
        await new Promise<void>((resolve) => {
          const request = http.get({
            host: "127.0.0.1",
            port,
            path: `/files/${meetingId}/${fileName}`,
          });
          request.on("response", (response) => {
            response.once("data", () => {
              response.destroy();
              resolve();
            });
          });
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal((await readdir("/proc/self/fd")).length, baseline);
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test(
    "an unreadable stored file returns storage_failed without stopping the server",
    { skip: process.getuid?.() === 0 },
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-backend-"));
      try {
        const backend = createBackend(directory);
        await backend.put(meetingId, fileName, png, "image/png");
        const storedPath = path.join(
          directory,
          meetingId,
          "file-uploads",
          fileName,
        );
        await fs.promises.chmod(storedPath, 0);
        await withBackend(backend, async (root) => {
          const failed = await fetch(`${root}/files/${meetingId}/${fileName}`);
          assert.equal(failed.status, 500);
          assert.deepEqual(await failed.json(), { code: "storage_failed" });
          assert.equal((await fetch(`${root}/health`)).status, 200);
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
}
