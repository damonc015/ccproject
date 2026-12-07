import { createApp } from './app.js';
import { readConfig } from './config.js';
import { openDatabase } from './storage/database.js';

const config = readConfig();
const db = openDatabase(config.databasePath);
const server = createApp({ db, ...config }).listen(config.port, config.host, () => {
  console.log(`Local API: http://${config.host}:${config.port} (development identity only)`);
  console.log(`Collaboration stub: ${config.enableCollabStub ? 'enabled; code is NOT executed' : 'disabled'}`);
});
server.on('error', error => { console.error(error.message); db.close(); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => { db.close(); }));
}
