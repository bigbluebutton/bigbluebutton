import type { Config } from "./config.js";
import { LocalStorage, type StorageBackend } from "./storage.js";

type StorageFactory = (config: Config) => StorageBackend;

export const STORAGE_FACTORIES: Record<string, StorageFactory> = {
  local: (config) => new LocalStorage(config.storage.local.basePath),
};

export function createStorage(config: Config): StorageBackend {
  const factory = STORAGE_FACTORIES[config.storage.backend];
  if (!factory)
    throw new Error(`Unknown storage backend: ${config.storage.backend}`);
  return factory(config);
}
