# BigBlueButton file upload service

`bbb-file-upload` stores meeting-scoped files without converting them. Nginx authenticates browser requests through bbb-web and forwards only the meeting identity, participant identity, allowed file groups and quotas. The service itself listens on port 8094 and must not be exposed to untrusted networks.

## Storage layout

The local backend stores each file as:

```text
/var/bigbluebutton/<meeting-id>/file-uploads/<uuid>.<extension>
```

Only PNG, JPEG, GIF and WebP are accepted in this release. The content signature selects the type; the submitted filename and `Content-Type` do not. The stored UUID prevents the original filename from entering the filesystem. Reads support a single HTTP byte range in `a-b`, `a-` or `-n` form.

Chat file attachment support extends the accepted set with PDF, MP4, MP3, OOXML and OpenDocument files, common archive formats, and UTF-8 text. Macro-enabled Office formats do not have a dedicated type: the browser rejects their extensions, while a direct upload is stored as ZIP because the service does not open archives to inspect their contents.

## Configuration

Packaged defaults are in `/usr/share/bbb-file-upload/config/default.yml`. Override them in `/etc/bigbluebutton/bbb-file-upload.yml`.

- `expressServer.host` and `expressServer.port`: listen address and port. `SERVER_HOST` overrides the host.
- `storage.backend`: backend name, currently `local`.
- `storage.local.basePath`: root containing meeting directories.
- `limits.maxFileSizeKb`: maximum file size.
- `limits.maxImageDimensionPx`: maximum width and height.
- `limits.maxFilesPerMeeting`: maximum stored file count.
- `limits.maxConcurrentUploadsPerUser` and `limits.maxConcurrentUploads`: in-flight upload limits.
- `rateLimit.windowInSeconds` and `rateLimit.maxRequestsPerWindow`: upload rate limit per meeting entry.
- `log.level`: service log level.

Meeting and participant byte quotas arrive from bbb-web after the `create` parameters are validated. They are intentionally not service configuration.

## Development

Use Node.js 24:

```bash
npm ci
npm run lint
npm run typecheck
npm test
```

`npm start` runs the TypeScript source with a watcher. `npm run build && npm run serve` runs the compiled service.

## HTTP API

- `POST /upload`: accepts one multipart field named `file`. This endpoint requires the internal identity and quota headers supplied by nginx.
- `GET /files/<meeting-id>/<stored-name>`: returns a whole file or one byte range.
- `GET /health`: returns the service status and active backend.

Every error is JSON with a stable `code`. Requests are logged without their query string; file contents, signed URLs and upload tokens are not logged.
