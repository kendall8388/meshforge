// "Keep or discard?" bar over the viewer for edits that are shown before they're saved
// (free reduce, free remesh). Only one at a time; a new one settles the old one as Discard.
import { L, applyLighting, setView } from './viewer.js';

let current = null;
export function showPreview({ title, detail = '', note = '', keepLabel = 'Keep (save a copy)', onKeep, onDiscard }) {
  if (current) current.discard();
  const el = document.createElement('div');
  el.id = 'previewBar';
  el.innerHTML = `<div class="pvText"><b></b><span class="pvDetail"></span><span class="pvNote"></span></div>
    <div class="pvBtns"><button class="pvWire" type="button">▦ Wireframe</button><button class="pvDiscard" type="button">Discard</button><button class="pvKeep accent" type="button"></button></div>`;
  el.querySelector('b').textContent = title;
  el.querySelector('.pvDetail').textContent = detail;
  const nn = el.querySelector('.pvNote'); nn.textContent = note; nn.hidden = !note;
  el.querySelector('.pvKeep').textContent = keepLabel;
  (document.getElementById('viewerWrap') || document.body).appendChild(el);
  const prevView = L.view;
  const wire = el.querySelector('.pvWire');
  wire.onclick = () => { const on = L.view === 'shaded'; setView(on ? 'overlay' : 'shaded'); wire.classList.toggle('on', on); };
  const close = () => { el.remove(); if (L.view !== prevView) setView(prevView); applyLighting(); current = null; };
  const busy = on => el.querySelectorAll('button').forEach(b => { b.disabled = on; });
  current = {
    async keep() { busy(true); try { await onKeep(); close(); } catch (e) { busy(false); throw e; } },
    discard() { onDiscard(); close(); },
  };
  const me = current;
  el.querySelector('.pvKeep').onclick = () => me.keep().catch(e => { el.querySelector('.pvNote').hidden = false; el.querySelector('.pvNote').textContent = e.message; });
  el.querySelector('.pvDiscard').onclick = () => me.discard();
  return current;
}
export const pendingPreview = () => current;
