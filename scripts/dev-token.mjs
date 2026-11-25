// Print fresh values for DEVICE_TOKEN and CONNECTIONS_KEY (paste into apps/backend/.dev.vars,
// and `wrangler secret put` them for the deployed Worker).
import { randomBytes } from 'node:crypto';

console.log(`DEVICE_TOKEN=${randomBytes(24).toString('base64url')}`);
console.log(`CONNECTIONS_KEY=${randomBytes(32).toString('base64')}`);
