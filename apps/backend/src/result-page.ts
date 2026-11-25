const TELEGRAM_URL = 'https://t.me/REPLACE_WITH_BOT_USERNAME';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The page the phone's browser lands on after Google sign-in: a big mark, one sentence, a way back to Telegram. */
export const resultPage = (ok: boolean, sentence: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#000000"><title>Lens on Demand</title><link rel="stylesheet" href="/site.css"></head><body class="result"><div class="wrap"><p class="mark">lens on demand</p><main><div class="result-mark" aria-hidden="true">${ok ? '✓' : '✕'}</div><p>${escape(sentence)}</p><a class="button" href="${TELEGRAM_URL}">Open Telegram</a></main></div></body></html>`;
