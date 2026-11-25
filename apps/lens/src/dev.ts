import { drawLensPage, renderPage, type Widget } from '@lod/widget-spec';
import { api } from './net.js';

const form = document.getElementById('f') as HTMLFormElement;
const input = document.getElementById('q') as HTMLInputElement;
const out = document.getElementById('out')!;
const lens = document.getElementById('lens')!;

const show = (w: Widget) => drawLensPage(renderPage(w), lens, 1);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  out.textContent = 'thinking...';
  try {
    const { widget } = await api.request(input.value);
    if (widget) show(widget);
    out.textContent = JSON.stringify(widget, null, 2);
  } catch (err) {
    out.textContent = String(err);
  }
});

// The current widget, if this page is opened against a backend that has one.
void api.current().then((r) => { if (r.widget) show(r.widget); }).catch(() => {});
