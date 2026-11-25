// Copy the built glasses app and studio into the Worker's static assets folder.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const app of ['lens', 'studio']) {
  const from = join(root, 'apps', app, 'dist');
  const to = join(root, 'apps', 'backend', 'public', app);
  if (!existsSync(from)) {
    console.error(`missing ${from}: run pnpm --filter @lod/${app} build first`);
    process.exit(1);
  }
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  console.log(`copied apps/${app}/dist -> apps/backend/public/${app}`);
}
