import assert from "node:assert/strict";
import http from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import {
  StorageError,
  type StorageBackend,
  type StoredFile,
  type StoredRange,
} from "../src/storage.js";

const meeting = "concurrency-meeting";
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x48, 0x44, 0x52]),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]),
  Buffer.alloc(1024 * 1024 - 24),
]);

const baseConfig: Config = {
  expressServer: { host: "127.0.0.1", port: 0 },
  storage: { backend: "local", local: { basePath: "" } },
  limits: {
    maxFileSizeKb: 2048,
    maxImageDimensionPx: 4096,
    maxFilesPerMeeting: 1000,
    maxConcurrentUploadsPerUser: 2,
    maxConcurrentUploads: 16,
  },
  rateLimit: { windowInSeconds: 60, maxRequestsPerWindow: 60 },
  log: { level: "silent" },
};

class MemoryBackend implements StorageBackend {
  readonly kind = "memory";
  readonly files = new Map<string, Buffer>();
  failNextPut = false;
  putBarrier?: Promise<void>;

  async put(meetingId: string, name: string, body: Buffer): Promise<void> {
    if (this.putBarrier) await this.putBarrier;
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new StorageError("expected failure");
    }
    this.files.set(`${meetingId}/${name}`, body);
  }

  async list(meetingId: string) {
    return [...this.files.entries()]
      .filter(([key]) => key.startsWith(`${meetingId}/`))
      .map(([key, body]) => ({ name: key.split("/").pop()!, size: body.length }));
  }

  async get(meetingId: string, name: string): Promise<StoredFile | null> {
    const body = this.files.get(`${meetingId}/${name}`);
    return body ? { body: Readable.from(body), size: body.length } : null;
  }

  async getSize(meetingId: string, name: string): Promise<number | null> {
    return this.files.get(`${meetingId}/${name}`)?.length ?? null;
  }

  async getRange(meetingId: string, name: string, start: number, end?: number): Promise<StoredRange | null> {
    const body = this.files.get(`${meetingId}/${name}`);
    if (!body) return null;
    const actualEnd = Math.min(end ?? body.length - 1, body.length - 1);
    return {
      body: Readable.from(body.subarray(start, actualEnd + 1)),
      size: body.length,
      start,
      end: actualEnd,
    };
  }
}

function headers(userId: string, quotaUserId: string, meetingId = meeting) {
  return {
    "Meeting-Id": meetingId,
    "User-Id": userId,
    "Upload-Groups": "image",
    "Meeting-Quota-Mb": "5",
    "User-Quota-Mb": "5",
    "Quota-User-Id": quotaUserId,
  };
}

function form(body = png) {
  const data = new FormData();
  data.append("file", new Blob([body]), "one.png");
  return data;
}

async function withServer(
  backend: StorageBackend,
  overrides: Partial<Config> = {},
  run: (root: string) => Promise<void>,
) {
  const config: Config = {
    ...baseConfig,
    ...overrides,
    limits: { ...baseConfig.limits, ...overrides.limits },
    rateLimit: { ...baseConfig.rateLimit, ...overrides.rateLimit },
  };
  const server = createApp(config, backend).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("ten simultaneous uploads store exactly the five allowed by the meeting quota", async () => {
  const backend = new MemoryBackend();
  await withServer(backend, {}, async (root) => {
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        fetch(`${root}/upload`, {
          method: "POST",
          headers: headers(`user-${index}`, String(index).padStart(64, "0")),
          body: form(),
        }),
      ),
    );
    assert.equal(responses.filter((response) => response.status === 201).length, 5);
    assert.equal(responses.filter((response) => response.status === 413).length, 5);
    assert.equal(backend.files.size, 5);
  });
});

test("a failed store releases its reservation and meetings account independently", async () => {
  const backend = new MemoryBackend();
  backend.failNextPut = true;
  await withServer(backend, {}, async (root) => {
    const first = await fetch(`${root}/upload`, {
      method: "POST",
      headers: headers("user-a", "a".repeat(64)),
      body: form(),
    });
    assert.equal(first.status, 500);
    const retry = await fetch(`${root}/upload`, {
      method: "POST",
      headers: headers("user-a", "a".repeat(64)),
      body: form(),
    });
    const otherMeeting = await fetch(`${root}/upload`, {
      method: "POST",
      headers: headers("user-a", "a".repeat(64), "other-meeting"),
      body: form(),
    });
    assert.equal(retry.status, 201);
    assert.equal(otherMeeting.status, 201);
  });
});

test("two sessions sharing Quota-User-Id share the participant quota", async () => {
  const backend = new MemoryBackend();
  await withServer(
    backend,
    {},
    async (root) => {
      const sharedQuotaId = "b".repeat(64);
      const first = await fetch(`${root}/upload`, {
        method: "POST",
        headers: { ...headers("session-a", sharedQuotaId), "User-Quota-Mb": "1" },
        body: form(),
      });
      const second = await fetch(`${root}/upload`, {
        method: "POST",
        headers: { ...headers("session-b", sharedQuotaId), "User-Quota-Mb": "1" },
        body: form(),
      });
      assert.equal(first.status, 201);
      assert.equal(second.status, 413);
      assert.deepEqual(await second.json(), { code: "user_quota_exceeded" });
    },
  );
});

test("the per-user in-flight limit rejects a concurrent upload and releases after completion", async () => {
  const backend = new MemoryBackend();
  let releasePut!: () => void;
  backend.putBarrier = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  await withServer(
    backend,
    { limits: { ...baseConfig.limits, maxConcurrentUploadsPerUser: 1 } },
    async (root) => {
      const first = fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-a", "a".repeat(64)),
        body: form(),
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      const blocked = await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-a", "a".repeat(64)),
        body: form(),
      });
      assert.equal(blocked.status, 429);
      releasePut();
      assert.equal((await first).status, 201);
      backend.putBarrier = undefined;
      const next = await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-a", "a".repeat(64)),
        body: form(),
      });
      assert.equal(next.status, 201);
    },
  );
});

test("rate-limit refusals do not consume in-flight capacity", async () => {
  const backend = new MemoryBackend();
  await withServer(
    backend,
    { rateLimit: { windowInSeconds: 60, maxRequestsPerWindow: 1 } },
    async (root) => {
      const first = await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-a", "a".repeat(64)),
        body: form(),
      });
      assert.equal(first.status, 201);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const refused = await fetch(`${root}/upload`, {
          method: "POST",
          headers: headers("user-a", "a".repeat(64)),
          body: form(),
        });
        assert.equal(refused.status, 429);
      }
      const otherUser = await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-b", "b".repeat(64)),
        body: form(),
      });
      assert.equal(otherUser.status, 201);
    },
  );
});

test("a connection cut during the multipart body releases the participant slot", async () => {
  const backend = new MemoryBackend();
  await withServer(
    backend,
    { limits: { ...baseConfig.limits, maxConcurrentUploadsPerUser: 1 } },
    async (root) => {
      const url = new URL(`${root}/upload`);
      await new Promise<void>((resolve) => {
        const request = http.request({
          host: url.hostname,
          port: url.port,
          path: url.pathname,
          method: "POST",
          headers: {
            ...headers("user-a", "a".repeat(64)),
            "Content-Type": "multipart/form-data; boundary=cut",
            "Content-Length": "1000000",
          },
        });
        request.on("error", () => resolve());
        request.write("--cut\r\nContent-Disposition: form-data; name=\"file\"; filename=\"one.png\"\r\n\r\n");
        request.destroy();
      });
      const next = await fetch(`${root}/upload`, {
        method: "POST",
        headers: headers("user-a", "a".repeat(64)),
        body: form(),
      });
      assert.equal(next.status, 201);
    },
  );
});
