import { createApp } from './app.js';
import { migrate } from './db.js';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is missing. Paste your Neon connection string into it.');
  process.exit(1);
}
await migrate();
const port = process.env.PORT || 3000;
createApp().listen(port, () => console.log(`Clock In N Out is running on port ${port}`));
