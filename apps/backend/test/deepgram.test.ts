import { describe, expect, it } from 'vitest';
import { audioPipe, type SttSession } from '../src/deepgram.js';

function fakeStt() {
  const sent: unknown[] = [];
  const stt: SttSession = { send: (f) => { sent.push(f); }, finish: async () => '', close: () => {} };
  return { stt, sent };
}

describe('audioPipe', () => {
  it('forwards Blob frames as ArrayBuffer bytes, never as a Blob', async () => {
    const { stt, sent } = fakeStt();
    const pipe = audioPipe();
    pipe.push(stt, new Blob([new Uint8Array([1, 2, 3, 4])]));
    await pipe.drained();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(sent[0] as ArrayBuffer)]).toEqual([1, 2, 3, 4]);
  });

  it('passes ArrayBuffer frames through and keeps arrival order across mixed frames', async () => {
    const { stt, sent } = fakeStt();
    const pipe = audioPipe();
    const a = new Uint8Array([1]).buffer;
    pipe.push(stt, a);
    pipe.push(stt, new Blob([new Uint8Array([2])]));
    pipe.push(stt, new Uint8Array([3]).buffer);
    await pipe.drained();
    expect(sent[0]).toBe(a);
    expect(sent.map((f) => new Uint8Array(f as ArrayBuffer)[0])).toEqual([1, 2, 3]);
  });

  it('drops frames when no session is open and survives a closed session', async () => {
    const pipe = audioPipe();
    pipe.push(null, new Uint8Array([1]).buffer);
    const closed: SttSession = { send: () => { throw new Error('closed'); }, finish: async () => '', close: () => {} };
    pipe.push(closed, new Uint8Array([1]).buffer);
    await expect(pipe.drained()).resolves.toBeUndefined();
  });
});
