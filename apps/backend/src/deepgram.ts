/**
 * Deepgram streaming speech-to-text from inside the Durable Object.
 * Workers open an outbound WebSocket with fetch + Upgrade. This is the
 * Wednesday spike: the URL params and message shapes are written from
 * Deepgram's live-streaming docs as remembered, not yet run.
 * Audio in: 16 kHz, 16-bit little-endian mono PCM, 100 ms frames (the SDK's format).
 */

export type SttSession = {
  send(frame: ArrayBuffer | Uint8Array): void;
  /** Flush and resolve with the final transcript. */
  finish(): Promise<string>;
  close(): void;
};

/**
 * Forwards lens mic frames to the STT session in arrival order. Under
 * compatibility_date 2026-11-01 a server WebSocket left at binaryType 'blob'
 * delivers Blobs, and WebSocket.send(blob) sends the text "[object Blob]",
 * so any Blob is read to bytes first.
 */
export function audioPipe() {
  let chain: Promise<void> = Promise.resolve();
  return {
    push(stt: SttSession | null, data: ArrayBuffer | Blob) {
      if (!stt) return;
      chain = chain.then(async () => {
        try { stt.send(data instanceof Blob ? await data.arrayBuffer() : data); } catch { /* session closed */ }
      });
    },
    drained: () => chain,
  };
}

export async function openDeepgram(apiKey: string, model: string): Promise<SttSession> {
  const params = new URLSearchParams({
    model, encoding: 'linear16', sample_rate: '16000', channels: '1', smart_format: 'true', punctuate: 'true',
  });
  const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
    headers: { Upgrade: 'websocket', Authorization: `Token ${apiKey}` },
  });
  const ws = res.webSocket;
  if (!ws) throw new Error(`Deepgram did not upgrade: ${res.status}`);
  ws.accept();

  const finals: string[] = [];
  let done: ((t: string) => void) | null = null;
  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer));
      const text: string | undefined = msg?.channel?.alternatives?.[0]?.transcript;
      if (msg.type === 'Results' && msg.is_final && text) finals.push(text);
      if (msg.type === 'Metadata' && done) done(finals.join(' ').trim());
    } catch { /* ignore non-JSON frames */ }
  });
  ws.addEventListener('close', () => done?.(finals.join(' ').trim()));

  return {
    send: (frame) => ws.send(frame),
    finish: () =>
      new Promise<string>((resolve) => {
        done = resolve;
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        setTimeout(() => resolve(finals.join(' ').trim()), 3000);
      }),
    close: () => { try { ws.close(); } catch { /* already closed */ } },
  };
}
