import { app } from './app.js';
import { connectToDatabase } from './config/db.js';
import { env } from './config/env.js';

async function startServer(): Promise<void> {
  await connectToDatabase();
  app.listen(env.PORT, () => {
    console.log(`API listening on port ${env.PORT}`);
  });
}

void startServer().catch((error: unknown) => {
  console.error('Failed to start API server', error);
  process.exitCode = 1;
});
