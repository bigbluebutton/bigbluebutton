import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { LocalStorage } from './storage.js';
const config=loadConfig();
if(config.storage.backend!=='local')throw new Error(`Unknown storage backend: ${config.storage.backend}`);
createApp(config,new LocalStorage(config.storage.local.basePath)).listen(config.expressServer.port,config.expressServer.host);
