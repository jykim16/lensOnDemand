const TELEGRAM_URL = 'https://t.me/lensondemand_bot';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The page the phone's browser lands on after Google sign-in: a big mark, one sentence, a way back to Telegram. */
export const resultPage = (ok: boolean, sentence: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#000000"><title>Lens on Demand</title><link rel="icon" href="/logo/favicon.svg" type="image/svg+xml"><link rel="icon" href="/logo/favicon-32.png" sizes="32x32" type="image/png"><link rel="apple-touch-icon" href="/logo/favicon-180.png"><link rel="stylesheet" href="/site.css"></head><body class="result"><div class="wrap"><header class="masthead"><img class="mark-logo" src="/logo/mark.svg" width="40" height="20" alt=""><p class="mark">lens on demand</p></header><main><div class="result-mark" aria-hidden="true">${ok ? '✓' : '✕'}</div><p>${escape(sentence)}</p><a class="button" href="${TELEGRAM_URL}">Open Telegram</a></main></div></body></html>`;
