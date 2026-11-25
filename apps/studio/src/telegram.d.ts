import type { Telegram } from '@twa-dev/types';

declare global {
  interface Window {
    /** Injected by https://telegram.org/js/telegram-web-app.js; missing outside Telegram. */
    Telegram?: Telegram;
  }
}
export {};
