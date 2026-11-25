import { api } from './net.js';

const form = document.getElementById('f') as HTMLFormElement;
const input = document.getElementById('q') as HTMLInputElement;
const out = document.getElementById('out')!;
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  out.textContent = 'thinking...';
  try {
    out.textContent = JSON.stringify(await api.request(input.value), null, 2);
  } catch (err) {
    out.textContent = String(err);
  }
});
