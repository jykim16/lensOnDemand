/** Worker secrets. Bindings and vars come from wrangler.toml via `wrangler types` (Env). */
export interface Secrets {
  OPENAI_API_KEY: string;
  DEEPGRAM_API_KEY: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_OWNER_ID: string;
  DEVICE_TOKEN: string;
  CONNECTIONS_KEY: string;
}

export type AppEnv = Env & Secrets;

/** One owner for the hackathon: the lens token and the Telegram owner map to the same Durable Object. */
export const OWNER = 'owner';

export function missingSecrets(env: Partial<Secrets>): string[] {
  const names: (keyof Secrets)[] = [
    'OPENAI_API_KEY', 'DEEPGRAM_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER_ID', 'DEVICE_TOKEN', 'CONNECTIONS_KEY',
  ];
  return names.filter((n) => !env[n]);
}
