import fs from "node:fs";
import yaml from "js-yaml";

export interface Config {
  expressServer: { host: string; port: number };
  storage: { backend: string; local: { basePath: string } };
  limits: {
    maxFileSizeKb: number;
    maxImageDimensionPx: number;
    maxFilesPerMeeting: number;
    maxConcurrentUploadsPerUser: number;
    maxConcurrentUploads: number;
  };
  rateLimit: { windowInSeconds: number; maxRequestsPerWindow: number };
  log: { level: string };
}

export function loadConfig(
  paths = [
    new URL("../config/default.yml", import.meta.url).pathname,
    "/etc/bigbluebutton/bbb-file-upload.yml",
  ],
): Config {
  let merged: Record<string, unknown> = {};
  for (const path of paths)
    if (fs.existsSync(path))
      merged = deepMerge(
        merged,
        yaml.load(fs.readFileSync(path, "utf8")) as Record<string, unknown>,
      );
  const config = merged as unknown as Config;
  if (
    !config.expressServer ||
    !config.storage ||
    !config.limits ||
    !config.rateLimit ||
    !config.log
  )
    throw new Error("Invalid configuration");
  validateInteger("expressServer.port", config.expressServer.port, 1, 65535);
  for (const key of [
    "maxFileSizeKb",
    "maxImageDimensionPx",
    "maxFilesPerMeeting",
    "maxConcurrentUploadsPerUser",
    "maxConcurrentUploads",
  ] as const)
    validateInteger(`limits.${key}`, config.limits[key], 1);
  for (const key of ["windowInSeconds", "maxRequestsPerWindow"] as const)
    validateInteger(`rateLimit.${key}`, config.rateLimit[key], 1);
  config.expressServer.host =
    process.env.SERVER_HOST || config.expressServer.host;
  return config;
}

function validateInteger(key: string, value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum)
    throw new Error(`Invalid configuration value for ${key}`);
}

function deepMerge(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...a };
  for (const [key, value] of Object.entries(b || {}))
    result[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? deepMerge(
            (result[key] || {}) as Record<string, unknown>,
            value as Record<string, unknown>,
          )
        : value;
  return result;
}
