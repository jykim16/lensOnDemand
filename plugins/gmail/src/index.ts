import { z } from 'zod';
import { defineTool, getJson, type PluginManifest, type ToolContext } from '@lod/plugin-kit';

/**
 * Gmail plugin: plain fetch against the Gmail REST API (Google's Node client may
 * not run on Workers). Written to the API docs but not yet run against a real
 * account: that happens after Google is connected in the studio.
 */

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const BODY_CAP = 2000;

type MsgMeta = { id: string; threadId: string; snippet?: string; payload?: Part; labelIds?: string[] };
type Part = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };

const header = (m: MsgMeta, name: string) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

function b64url(data: string): string {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function plainText(p: Part | undefined): string {
  if (!p) return '';
  if (p.mimeType === 'text/plain' && p.body?.data) return b64url(p.body.data);
  for (const c of p.parts ?? []) {
    const t = plainText(c);
    if (t) return t;
  }
  if (p.mimeType === 'text/html' && p.body?.data) return b64url(p.body.data).replace(/<[^>]+>/g, ' ');
  return '';
}

const fromName = (from: string) => from.replace(/<.*>/, '').replace(/"/g, '').trim() || from;

async function modify(ctx: ToolContext, id: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }) {
  await getJson(ctx, `${API}/messages/${id}/modify`, { method: 'POST', body: JSON.stringify(body) });
  return { ok: true, id };
}

export const gmail: PluginManifest = {
  name: 'gmail',
  title: 'Gmail',
  description: 'Search, read, archive and star email, and draft replies.',
  auth: {
    kind: 'oauth',
    provider: 'google',
    scopes: ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.compose'],
  },
  tools: [
    defineTool({
      name: 'search',
      description:
        "Search the mailbox with Gmail's own query syntax, e.g. 'from:priya invoice newer_than:30d', "
        + "or 'is:unread -from:me' for unread mail from other people.",
      input: z.object({ query: z.string(), max: z.number().int().min(1).max(10) }),
      readOnly: true,
      lens: {
        widget: 'list',
        itemLabel: '{from} · {subject}',
        maxItems: 5,
        // A mailbox moves under the wearer's feet: an inbox older than a minute is worth
        // dating rather than drawing as live.
        ttlSec: 60,
        onOpen: (ref) => ({ tool: 'read', args: { id: ref } }),
      },
      async run({ query, max }, ctx) {
        const list = await getJson<{ messages?: { id: string }[] }>(
          ctx, `${API}/messages?maxResults=${max}&q=${encodeURIComponent(query)}`,
        );
        const metas = await Promise.all(
          (list.messages ?? []).map((m) =>
            getJson<MsgMeta>(ctx, `${API}/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`),
          ),
        );
        return metas.map((m) => ({ id: m.id, from: fromName(header(m, 'From')), subject: header(m, 'Subject'), date: header(m, 'Date') }));
      },
    }),
    defineTool({
      name: 'read',
      description: 'Read one message as plain text, cut to 2,000 characters.',
      input: z.object({ id: z.string() }),
      readOnly: true,
      lens: {
        widget: 'reader',
        present: (r) => {
          const m = r as { subject: string; from: string; text: string };
          return { title: m.subject || '(no subject)', body: `${m.from}\n${m.text}` };
        },
      },
      async run({ id }, ctx) {
        const m = await getJson<MsgMeta>(ctx, `${API}/messages/${id}?format=full`);
        const text = plainText(m.payload).replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
        return { id, from: fromName(header(m, 'From')), subject: header(m, 'Subject'), text: text.slice(0, BODY_CAP) };
      },
    }),
    defineTool({
      name: 'archive',
      description: 'Archive a message (remove it from the inbox).',
      input: z.object({ id: z.string() }),
      destructive: true,
      run: ({ id }, ctx) => modify(ctx, id, { removeLabelIds: ['INBOX'] }),
    }),
    defineTool({
      name: 'star',
      description: 'Star a message.',
      input: z.object({ id: z.string() }),
      run: ({ id }, ctx) => modify(ctx, id, { addLabelIds: ['STARRED'] }),
    }),
    defineTool({
      name: 'draft_reply',
      description: 'Save a reply as a draft in the same thread. It is never sent from the lens.',
      input: z.object({ id: z.string(), text: z.string().max(2000) }),
      async run({ id, text }, ctx) {
        const m = await getJson<MsgMeta>(ctx, `${API}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID`);
        const subject = header(m, 'Subject');
        const raw = [
          `To: ${header(m, 'From')}`,
          `Subject: ${subject.startsWith('Re:') ? subject : `Re: ${subject}`}`,
          `In-Reply-To: ${header(m, 'Message-ID')}`,
          `References: ${header(m, 'Message-ID')}`,
          'Content-Type: text/plain; charset="UTF-8"',
          '',
          text,
        ].join('\r\n');
        const bytes = new TextEncoder().encode(raw);
        const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const d = await getJson<{ id: string }>(ctx, `${API}/drafts`, {
          method: 'POST', body: JSON.stringify({ message: { raw: encoded, threadId: m.threadId } }),
        });
        return { ok: true, draftId: d.id };
      },
    }),
  ],
};

export default gmail;
