import { buildApp, warmAssets } from './app.ts';
import { loadConfig } from './config.ts';

const cfg = loadConfig();
const { app, db, close } = await buildApp(cfg);

await warmAssets();
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`Crewline is running on port ${cfg.port} with the ${db.kind} database`);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    close().then(() => process.exit(0), () => process.exit(1));
  });
}
