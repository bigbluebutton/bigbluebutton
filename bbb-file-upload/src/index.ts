import pino from "pino";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createStorage } from "./storage-factory.js";

const config = loadConfig();
const storage = createStorage(config);
const logger = pino({ level: config.log.level });

createApp(config, storage, logger).listen(
  config.expressServer.port,
  config.expressServer.host,
  () => {
    logger.info(
      {
        host: config.expressServer.host,
        port: config.expressServer.port,
        backend: storage.kind,
      },
      "file upload service started",
    );
  },
);
