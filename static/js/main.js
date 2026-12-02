// Entry point: loads every module, global keyboard shortcuts, startup.
// Each module wires up its own part of the page when it loads.
import { $, closeConfirm } from './util.js';
import { L, SURFACES, VIEWS, setSurface, setView } from './viewer.js';
import './model.js';
import './inspect.js';
import './anim.js';
import { refreshBalance } from './header.js';
import { loadConfig } from './generate.js';
import { refreshJobs } from './library.js';
import './viewerui.js';
import './editor.js';
import './export.js';
import './rigui.js';
import './aianim.js';
import './agent.js';
import { closeSpriteDialog } from './sprites.js';
import { closeModal } from './actions.js';
import './mobile.js';

// Global shortcuts: Ctrl+Enter generate, W wireframe, V surface, Esc closes the topmost overlay
document.addEventListener('keydown', e => {
  // the sprite dialog is modal: Esc closes it, other shortcuts pause while it's open
  if (!$('spriteDlg').hidden) { if (e.key === 'Escape') closeSpriteDialog(); return; }
  // Ctrl/Cmd+Enter generates from anywhere (except inside dialogs)
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && $('modal').hidden && $('confirmDlg').hidden) {
    if (!$('generateBtn').disabled) { e.preventDefault(); $('generateBtn').click(); }
    return;
  }
  if (e.key === 'Escape' && !$('confirmDlg').hidden) { closeConfirm(false); return; }
  // W cycles the wireframe view: off → over model → wires only
  if ((e.key === 'w' || e.key === 'W') && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !e.target.closest('input, textarea, select, [contenteditable]') && $('modal').hidden && $('confirmDlg').hidden) {
    setView(VIEWS[(VIEWS.indexOf(L.view) + 1) % VIEWS.length]);
    return;
  }
  // V cycles the surface: textured → clay → normals → UV checker
  if ((e.key === 'v' || e.key === 'V') && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !e.target.closest('input, textarea, select, [contenteditable]') && $('modal').hidden && $('confirmDlg').hidden) {
    setSurface(SURFACES[(SURFACES.indexOf(L.surface) + 1) % SURFACES.length]);
    return;
  }
  if (e.key === 'Escape' && e.target.id === 'libSearch' && e.target.value) {
    e.target.value = ''; refreshJobs(); return;
  }
  if (e.key !== 'Escape' || e.target.closest('input, textarea, select')) return;
  const menu = document.getElementById('dlMenu');
  if (!$('lightbox').hidden) $('lightbox').hidden = true;
  else if (!$('modal').hidden) closeModal();
  else if (menu && !menu.hidden) menu.hidden = true;
  else if (!$('lightPanel').hidden) { $('lightPanel').hidden = true; $('lightBtn').classList.remove('on'); }
  else if (!$('mapsPanel').hidden) { $('mapsPanel').hidden = true; $('mapsBtn').classList.remove('on'); }
});

loadConfig().then(refreshJobs);
refreshBalance();
