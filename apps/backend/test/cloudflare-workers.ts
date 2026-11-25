/**
 * Test stand-in for the `cloudflare:workers` module (aliased in vitest.config.ts).
 * The Durable Object base class only carries ctx and env, which is all device.ts
 * takes from it, so the unit tests can build a real DeviceObject over a real SQLite.
 */

export class DurableObject<E = unknown> {
  ctx: unknown;
  env: E;

  constructor(ctx: unknown, env: E) {
    this.ctx = ctx;
    this.env = env;
  }
}
