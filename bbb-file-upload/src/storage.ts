import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { MEETING_ID, UPLOADS_DIRECTORY, validLayout } from "./layout.js";

export class StorageError extends Error {}

export class StorageRangeError extends StorageError {
  constructor(readonly size: number) {
    super("Range outside file");
  }
}

export interface StoredFile {
  body: Readable;
  size: number;
}

export interface StoredRange extends StoredFile {
  start: number;
  end: number;
}

export interface StorageBackend {
  readonly kind: string;
  put(
    meetingId: string,
    name: string,
    body: Buffer,
    mime: string,
  ): Promise<void>;
  list(meetingId: string): Promise<{ name: string; size: number }[]>;
  get(meetingId: string, name: string): Promise<StoredFile | null>;
  getSize(meetingId: string, name: string): Promise<number | null>;
  getRange(
    meetingId: string,
    name: string,
    start: number,
    end?: number,
  ): Promise<StoredRange | null>;
}

export class LocalStorage implements StorageBackend {
  readonly kind = "local";

  constructor(private basePath: string) {}

  private target(meetingId: string, name: string): string {
    if (!validLayout(meetingId, name))
      throw new StorageError("Invalid storage path");
    return path.join(this.basePath, meetingId, UPLOADS_DIRECTORY, name);
  }

  async put(meetingId: string, name: string, body: Buffer): Promise<void> {
    const target = this.target(meetingId, name);
    const temporary = `${target}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(temporary, body, { flag: "wx" });
      await fs.promises.rename(temporary, target);
    } catch (cause) {
      await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
      throw new StorageError("Storage write failed", { cause });
    }
  }

  async list(meetingId: string): Promise<{ name: string; size: number }[]> {
    if (!MEETING_ID.test(meetingId))
      throw new StorageError("Invalid storage path");
    try {
      const directory = path.join(this.basePath, meetingId, UPLOADS_DIRECTORY);
      const names = await fs.promises
        .readdir(directory)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
      const files: { name: string; size: number }[] = [];
      for (const name of names) {
        if (!validLayout(meetingId, name)) continue;
        try {
          const stat = await fs.promises.stat(path.join(directory, name));
          if (stat.isFile()) files.push({ name, size: stat.size });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      return files;
    } catch (cause) {
      throw new StorageError("Storage listing failed", { cause });
    }
  }

  async getSize(meetingId: string, name: string): Promise<number | null> {
    const target = this.target(meetingId, name);
    try {
      return (await fs.promises.stat(target)).size;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new StorageError("Storage read failed", { cause });
    }
  }

  async get(meetingId: string, name: string): Promise<StoredFile | null> {
    const target = this.target(meetingId, name);
    try {
      const handle = await fs.promises.open(target, "r");
      try {
        const stat = await handle.stat();
        return { body: handle.createReadStream(), size: stat.size };
      } catch (cause) {
        await handle.close().catch(() => undefined);
        throw cause;
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new StorageError("Storage read failed", { cause });
    }
  }

  async getRange(
    meetingId: string,
    name: string,
    start: number,
    end?: number,
  ): Promise<StoredRange | null> {
    const target = this.target(meetingId, name);
    try {
      const handle = await fs.promises.open(target, "r");
      try {
        const stat = await handle.stat();
        if (start >= stat.size) throw new StorageRangeError(stat.size);
        const actualEnd = Math.min(end ?? stat.size - 1, stat.size - 1);
        return {
          body: handle.createReadStream({ start, end: actualEnd }),
          size: stat.size,
          start,
          end: actualEnd,
        };
      } catch (cause) {
        await handle.close().catch(() => undefined);
        throw cause;
      }
    } catch (cause) {
      if (cause instanceof StorageRangeError) throw cause;
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new StorageError("Storage read failed", { cause });
    }
  }
}
