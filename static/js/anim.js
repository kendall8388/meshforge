// Animation playback bar.
import { S } from './state.js';
import { $ } from './util.js';
import { animScrubEl, animTimeEl } from './viewer.js';

function playClip(i) {
  if (!S.mixer) return;
  S.mixer.stopAllAction();
  S.activeAction = S.mixer.clipAction(S.animClips[i]).reset().play();
  S.animPaused = false;
  S.mixer.timeScale = S.animSpeed;
  animScrubEl.max = S.animClips[i].duration.toFixed(2);
  animScrubEl.value = 0;
  document.getElementById('animPlay').textContent = '⏸';
}

// ---------- animation bar ----------
$('animPlay').onclick = () => {
  if (!S.mixer) return;
  S.animPaused = !S.animPaused;
  S.mixer.timeScale = S.animPaused ? 0 : S.animSpeed;
  $('animPlay').textContent = S.animPaused ? '▶' : '⏸';
};
$('animSel').onchange = e => playClip(parseInt(e.target.value));
$('animSpeed').onchange = e => {
  S.animSpeed = parseFloat(e.target.value);
  if (S.mixer && !S.animPaused) S.mixer.timeScale = S.animSpeed;
};
animScrubEl.oninput = () => {
  if (!S.mixer || !S.activeAction) return;
  S.scrubbing = true;
  S.activeAction.time = parseFloat(animScrubEl.value);
  S.mixer.update(0);
  animTimeEl.textContent = `${S.activeAction.time.toFixed(1)} / ${S.activeAction.getClip().duration.toFixed(1)}s`;
};
animScrubEl.onchange = () => { S.scrubbing = false; };

export { playClip };
