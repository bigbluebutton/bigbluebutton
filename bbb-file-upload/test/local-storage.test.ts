import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LocalStorage, StorageError } from "../src/storage.js";

const meetingId = "meeting-storage-tests";
const fileName = "123e4567-e89b-42d3-a456-426614174000.png";

test("local storage removes its temporary file after rename fails", async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-local-"));
  try {
    const rename = context.mock.method(fs.promises, "rename", async () => {
      throw new Error("rename failed");
    });
    await assert.rejects(
      new LocalStorage(directory).put(
        meetingId,
        fileName,
        Buffer.from("x"),
        "image/png",
      ),
      StorageError,
    );
    assert.equal(rename.mock.callCount(), 1);
    const files = await readdir(
      path.join(directory, meetingId, "file-uploads"),
    );
    assert.deepEqual(files, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("local storage ignores a file that vanishes while it is listed", async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-local-"));
  try {
    const storage = new LocalStorage(directory);
    await storage.put(meetingId, fileName, Buffer.from("x"), "image/png");
    context.mock.method(fs.promises, "stat", async () => {
      const error = new Error("gone") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    });
    assert.deepEqual(await storage.list(meetingId), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const read of ["get", "getRange"] as const) {
  test(`local storage closes the file handle when stat fails in ${read}`, async (context) => {
    const directory = await mkdtemp(path.join(tmpdir(), "bbb-fu-local-"));
    try {
      const storage = new LocalStorage(directory);
      let closed = 0;
      context.mock.method(fs.promises, "open", async () => ({
        stat: async () => {
          throw new Error("stat failed");
        },
        close: async () => {
          closed += 1;
        },
      }));
      await assert.rejects(
        read === "get"
          ? storage.get(meetingId, fileName)
          : storage.getRange(meetingId, fileName, 0),
        StorageError,
      );
      assert.equal(closed, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
