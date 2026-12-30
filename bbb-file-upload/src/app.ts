import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import multer from "multer";
import pino, { type Logger } from "pino";
import type { Config } from "./config.js";
import { MEETING_ID, STORED_NAME } from "./layout.js";
import {
  StorageError,
  StorageRangeError,
  type StorageBackend,
} from "./storage.js";
import { detectType, FILE_TYPES } from "./types.js";

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, number> = {},
  ) {
    super(code);
  }
}

interface Identity {
  meetingId: string;
  userId: string;
  groups: Set<string>;
  meetingQuota: number;
  userQuota: number;
  quotaUserId: string;
}

interface RangeRequest {
  start?: number;
  end?: number;
}

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const QUOTA_ID = /^[a-f0-9]{64}$/;

export function createApp(
  config: Config,
  backend: StorageBackend,
  logger?: Logger,
) {
  const log = logger ?? pino({ level: config.log.level });
  const app = express();
  app.disable("x-powered-by");
  app.use(requestLogger(log));

  const parseUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.limits.maxFileSizeKb * 1024, files: 1 },
    defParamCharset: "utf8",
  }).single("file");

  const activeUploads = new Map<string, number>();
  const requestHistory = new Map<string, number[]>();
  const participantUsage = new Map<string, number>();
  const meetingQueues = new Map<string, Promise<void>>();
  const globalUploads = { value: 0 };

  async function pruneUploadMemory(now = Date.now()) {
    const cutoff = now - config.rateLimit.windowInSeconds * 1000;
    for (const [key, history] of requestHistory) {
      const current = history.filter((time) => time > cutoff);
      if (current.length === 0) requestHistory.delete(key);
      else requestHistory.set(key, current);
    }

    const meetings = new Set(
      [...participantUsage.keys()].map((key) => key.slice(0, key.indexOf(":"))),
    );
    for (const meetingId of meetings) {
      await enqueue(meetingId, async () => {
        if ((await backend.list(meetingId)).length !== 0) return;
        // Usage lives at least as long as the meeting's stored files. The daily
        // cleanup removes those files only after the meeting retention window.
        for (const key of participantUsage.keys())
          if (key.startsWith(`${meetingId}:`)) participantUsage.delete(key);
      });
    }
  }

  const maintenanceTimer = setInterval(
    () => void pruneUploadMemory().catch((error) => log.error({ error }, "upload memory cleanup failed")),
    Math.max(1000, config.rateLimit.windowInSeconds * 1000),
  );
  maintenanceTimer.unref();
  app.locals.pruneUploadMemory = pruneUploadMemory;
  app.locals.uploadMemorySizes = () => ({
    requestHistory: requestHistory.size,
    participantUsage: participantUsage.size,
  });

  function reserveSlot(identity: Identity): () => void {
    const key = `${identity.meetingId}:${identity.userId}`;
    const cutoff = Date.now() - config.rateLimit.windowInSeconds * 1000;
    const history = (requestHistory.get(key) ?? []).filter(
      (time) => time > cutoff,
    );
    if (
      history.length >= config.rateLimit.maxRequestsPerWindow ||
      (activeUploads.get(key) ?? 0) >=
        config.limits.maxConcurrentUploadsPerUser ||
      globalUploads.value >= config.limits.maxConcurrentUploads
    ) {
      throw new HttpError(429, "rate_limited");
    }
    history.push(Date.now());
    requestHistory.set(key, history);
    activeUploads.set(key, (activeUploads.get(key) ?? 0) + 1);
    globalUploads.value += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = Math.max(0, (activeUploads.get(key) ?? 1) - 1);
      if (remaining === 0) activeUploads.delete(key);
      else activeUploads.set(key, remaining);
      globalUploads.value = Math.max(0, globalUploads.value - 1);
    };
  }

  async function enqueue<T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = meetingQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stored = previous.then(() => current);
    meetingQueues.set(key, stored);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (meetingQueues.get(key) === stored) meetingQueues.delete(key);
    }
  }

  async function storeFile(
    identity: Identity,
    body: Buffer,
    declaredName: string,
  ) {
    const type = detectType(body, declaredName);
    if (!type || !identity.groups.has(type.group)) {
      throw new HttpError(415, "unsupported_file_type");
    }
    const dimensions = type.dimensions?.(body);
    if (type.dimensions && !dimensions)
      throw new HttpError(422, "unreadable_dimensions");
    if (
      dimensions &&
      (dimensions.width > config.limits.maxImageDimensionPx ||
        dimensions.height > config.limits.maxImageDimensionPx)
    ) {
      throw new HttpError(422, "image_dimensions_exceed_maximum", {
        maxWidth: config.limits.maxImageDimensionPx,
        maxHeight: config.limits.maxImageDimensionPx,
        sentWidth: dimensions.width,
        sentHeight: dimensions.height,
      });
    }
    return enqueue(identity.meetingId, async () => {
      const files = await backend.list(identity.meetingId);
      const meetingUsage = files.reduce((total, file) => total + file.size, 0);
      const participantKey = `${identity.meetingId}:${identity.quotaUserId}`;
      const userUsage = participantUsage.get(participantKey) ?? 0;
      if (files.length >= config.limits.maxFilesPerMeeting) {
        throw new HttpError(413, "meeting_file_limit_exceeded");
      }
      if (meetingUsage + body.length > identity.meetingQuota) {
        throw new HttpError(413, "meeting_quota_exceeded");
      }
      if (userUsage + body.length > identity.userQuota) {
        throw new HttpError(413, "user_quota_exceeded");
      }
      const storedName = `${randomUUID()}.${type.ext}`;
      await backend.put(identity.meetingId, storedName, body, type.mime);
      participantUsage.set(participantKey, userUsage + body.length);
      return {
        url: `/bigbluebutton/fileUpload/${identity.meetingId}/${storedName}`,
        name: displayName(declaredName, type.accepted, type.ext),
        size: body.length,
        mime: type.mime,
      };
    });
  }

  function handleUpload(
    request: Request,
    response: Response,
    next: NextFunction,
  ) {
    let identity: Identity;
    let release: () => void;
    try {
      identity = readIdentity(request);
      release = reserveSlot(identity);
    } catch (error) {
      next(error);
      return;
    }
    response.once("close", release);
    parseUpload(request, response, async (parseError) => {
      if (parseError) {
        next(multipartError(parseError));
        return;
      }
      try {
        if (!request.file) throw new HttpError(400, "no_file");
        response
          .status(201)
          .json(
            await storeFile(
              identity,
              request.file.buffer,
              request.file.originalname,
            ),
          );
      } catch (error) {
        next(error);
      }
    });
  }

  async function handleRead(
    request: Request,
    response: Response,
    next: NextFunction,
  ) {
    try {
      const meetingId = request.params.meetingId;
      const name = request.params.name;
      if (
        typeof meetingId !== "string" ||
        typeof name !== "string" ||
        !MEETING_ID.test(meetingId) ||
        !STORED_NAME.test(name)
      ) {
        throw new HttpError(400, "invalid_path");
      }
      const type = FILE_TYPES.find((candidate) =>
        name.endsWith(`.${candidate.ext}`),
      );
      if (!type) throw new HttpError(400, "invalid_path");
      const rangeHeader = request.get("Range");
      if (!rangeHeader) {
        const file = await backend.get(meetingId, name);
        if (!file) throw new HttpError(404, "not_found");
        setReadHeaders(response, type.mime, type.disposition, file.size);
        await sendStream(file.body, response);
        return;
      }
      const size = await backend.getSize(meetingId, name);
      if (size === null) throw new HttpError(404, "not_found");
      const bounds = resolveRange(parseRange(rangeHeader), size);
      if (!bounds) {
        response.set("Content-Range", `bytes */${size}`);
        throw new HttpError(416, "range_not_satisfiable");
      }
      const part = await backend.getRange(
        meetingId,
        name,
        bounds.start,
        bounds.end,
      );
      if (!part) throw new HttpError(404, "not_found");
      setReadHeaders(
        response,
        type.mime,
        type.disposition,
        part.end - part.start + 1,
      );
      response
        .status(206)
        .set("Content-Range", `bytes ${part.start}-${part.end}/${part.size}`);
      await sendStream(part.body, response);
    } catch (error) {
      if (response.headersSent) response.destroy(error as Error);
      else next(error);
    }
  }

  app.post("/upload", handleUpload);
  app.get("/files/:meetingId/:name", handleRead);

  app.get("/health", (_request, response) => {
    response.json({ status: "ok", backend: backend.kind });
  });

  app.use((_request: Request, response: Response) => {
    sendError(response, new HttpError(404, "not_found"));
  });

  app.use(
    (
      error: unknown,
      request: Request,
      response: Response,
      _next: NextFunction,
    ) => {
      void _next;
      if (response.headersSent) {
        response.destroy(error as Error);
        return;
      }
      if (error instanceof URIError) {
        sendError(response, new HttpError(400, "invalid_path"));
        return;
      }
      if (error instanceof HttpError) {
        sendError(response, error);
        return;
      }
      if (error instanceof StorageRangeError) {
        response.set("Content-Range", `bytes */${error.size}`);
        sendError(response, new HttpError(416, "range_not_satisfiable"));
        return;
      }
      if (error instanceof StorageError) {
        log.error(
          { err: error, meetingId: request.params.meetingId },
          "storage failure",
        );
        sendError(response, new HttpError(500, "storage_failed"));
        return;
      }
      log.error(
        { err: error, meetingId: request.params.meetingId },
        "unexpected failure",
      );
      sendError(response, new HttpError(500, "internal_error"));
    },
  );

  return app;
}

function readIdentity(request: Request): Identity {
  const meetingId = request.get("Meeting-Id") ?? "";
  const userId = request.get("User-Id") ?? "";
  const groups = new Set(
    (request.get("Upload-Groups") ?? "").split(",").filter(Boolean),
  );
  const meetingQuotaMb = Number(request.get("Meeting-Quota-Mb"));
  const userQuotaMb = Number(request.get("User-Quota-Mb"));
  const quotaUserId = request.get("Quota-User-Id") ?? "";
  if (
    !MEETING_ID.test(meetingId) ||
    !USER_ID.test(userId) ||
    groups.size === 0 ||
    [...groups].some((group) => !["image", "file"].includes(group)) ||
    !Number.isInteger(meetingQuotaMb) ||
    meetingQuotaMb < 1 ||
    !Number.isInteger(userQuotaMb) ||
    userQuotaMb < 1 ||
    !QUOTA_ID.test(quotaUserId)
  ) {
    throw new HttpError(401, "unauthorized");
  }
  return {
    meetingId,
    userId,
    groups,
    meetingQuota: meetingQuotaMb * 1024 * 1024,
    userQuota: userQuotaMb * 1024 * 1024,
    quotaUserId,
  };
}

function multipartError(error: unknown): HttpError {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return new HttpError(413, "file_too_large");
  }
  return new HttpError(400, "invalid_upload");
}

function sendError(response: Response, error: HttpError) {
  response
    .status(error.status)
    .set("Cache-Control", "no-store")
    .json({
      code: error.code,
      ...error.details,
    });
}

function requestLogger(logger: Logger) {
  return (request: Request, response: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();
    let logged = false;
    const write = () => {
      if (logged) return;
      logged = true;
      logger.info(
        {
          method: request.method,
          path: request.originalUrl.split("?")[0],
          status: response.statusCode,
          durationMs: Number(process.hrtime.bigint() - started) / 1_000_000,
        },
        `${request.method} ${request.originalUrl.split("?")[0]}`,
      );
    };
    response.once("finish", write);
    response.once("close", write);
    next();
  };
}

async function sendStream(body: NodeJS.ReadableStream, response: Response) {
  await pipeline(body, response);
}

export function displayName(
  input: string,
  accepted: string[],
  canonical: string,
) {
  let name = [...(input.split(/[\\/]/).pop() ?? "")]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("")
    .trim();
  const extension = name.split(".").pop()?.toLowerCase();
  if (!accepted.includes(extension ?? "")) name += `.${canonical}`;
  if (
    !name ||
    accepted.some((candidate) => name.toLowerCase() === `.${candidate}`)
  ) {
    name = `file.${canonical}`;
  }
  if (name.length > 255) {
    const suffix = `.${canonical}`;
    name = `${name.slice(0, 255 - suffix.length)}${suffix}`;
  }
  return name;
}

function parseRange(value: string): RangeRequest | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  return {
    start: match[1] ? Number(match[1]) : undefined,
    end: match[2] ? Number(match[2]) : undefined,
  };
}

function resolveRange(range: RangeRequest | null, size: number) {
  if (!range) return null;
  if (range.start === undefined) {
    const suffixLength = range.end ?? 0;
    if (suffixLength <= 0) return null;
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  if (
    range.start >= size ||
    (range.end !== undefined && range.end < range.start)
  )
    return null;
  return { start: range.start, end: Math.min(range.end ?? size - 1, size - 1) };
}

function setReadHeaders(
  response: Response,
  mime: string,
  disposition: string,
  length: number,
) {
  response.set({
    "Content-Type": mime,
    "Content-Disposition": disposition,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, max-age=86400, immutable",
    "Accept-Ranges": "bytes",
    "Content-Length": String(length),
  });
}
