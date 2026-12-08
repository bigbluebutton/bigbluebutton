import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createStorage } from './storage-factory.js';
const config=loadConfig();
createApp(config,createStorage(config)).listen(config.expressServer.port,config.expressServer.host);
