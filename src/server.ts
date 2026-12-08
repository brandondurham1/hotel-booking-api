import { app } from './app.js';
import { config, connectDb } from './config/index.js';

await connectDb();
app.listen(config.port, '0.0.0.0', () => {
  console.log(`[api] Hotel backend on http://localhost:${config.port}  (admin panel at /admin, API at /api)`);
});
