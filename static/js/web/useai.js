// Browser edition: "🤖 Use with AI" — how to have Claude (Cowork, Claude Code, claude.ai with a
// browser) or another agent drive MeshForge: a prompt to paste, and the MCP connector line.
const SITE = 'https://www.keyframe.it.com';
const PROMPT = `I'm using MeshForge, a free browser tool for 3D game characters, at ${SITE}/meshforge/ — open it in your browser (or use the keyframe-mcp connector's meshforge_* tools).

Read ${SITE}/llms.txt first (section "MeshForge for AI agents"). In the page, everything is on window.meshforge: await meshforge.ready(), then meshforge.help(). Positions are in character space (+x the character's right, +y up, +z forward, metres).
- To animate: getSkeleton() and animationGuide(), then buildAnimation(spec), look at renderContactSheet({animation}) and refine with {replace:true}.
- To rig an unrigged model: startRig({template:'humanoid'}), check renderRig() (joints over a measuring grid), fix with setRigJoints, add held weapons with addProp, then bindRig().
Save with saveProject({name}) and show me the result.

My task: `;
const MCP = 'claude mcp add keyframe -- npx -y keyframe-mcp';

export function initUseAi() {
  const wrap = document.createElement('div');
  wrap.id = 'aiUseDlg'; wrap.hidden = true;
  wrap.innerHTML = `
    <div id="aiUseBox" role="dialog" aria-modal="true" aria-labelledby="aiUseTitle">
      <div id="aiUseTitle">🤖 Use MeshForge with an AI agent</div>
      <p class="keyLead">Claude (Cowork, Claude Code, or Claude in Chrome) and other agents can rig and animate models here for you: placing joints, adding weapon bones, writing animations, checking them frame by frame and saving to your library.</p>
      <ol class="keySteps">
        <li><b>Agent with a browser</b> (Claude in Chrome, Cowork, GPT agents): paste this prompt and add your task.
          <div class="aiUseRow"><textarea readonly rows="5" id="aiUsePrompt"></textarea></div>
          <button type="button" id="aiUseCopy">Copy prompt</button></li>
        <li><b>MCP client</b> (Claude Code, Claude Desktop, Cursor…): add the Keyframe.it connector — it opens MeshForge in its own Chrome profile and gives the agent <code>meshforge_*</code> tools with pictures.
          <div class="aiUseRow"><code id="aiUseMcp"></code> <button type="button" id="aiUseCopyMcp">Copy</button></div></li>
      </ol>
      <p class="keyNote">Agents use your library in the browser they run in. Generating new models still bills your fal.ai key, so a good agent asks first; rigging, animating, rendering and saving are free.</p>
      <div class="modalBtns"><span class="keySpacer"></span><a href="${SITE}/llms.txt" target="_blank" rel="noopener">Full API reference</a><button id="aiUseClose" type="button">Close</button></div>
    </div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('#aiUsePrompt').value = PROMPT;
  wrap.querySelector('#aiUseMcp').textContent = MCP;
  const copy = async (text, btn) => {
    try { await navigator.clipboard.writeText(text); const t = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = t; }, 1500); }
    catch { /* select it instead */ }
  };
  wrap.querySelector('#aiUseCopy').onclick = e => copy(PROMPT, e.target);
  wrap.querySelector('#aiUseCopyMcp').onclick = e => copy(MCP, e.target);
  const close = () => { wrap.hidden = true; };
  wrap.querySelector('#aiUseClose').onclick = close;
  wrap.onclick = e => { if (e.target === wrap) close(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !wrap.hidden) close(); });
  const btn = document.createElement('button');
  btn.className = 'hbtn'; btn.id = 'aiUseBtn'; btn.type = 'button';
  btn.title = 'Let Claude or another AI agent rig and animate here';
  btn.textContent = '🤖 Use with AI';
  btn.onclick = () => { wrap.hidden = false; };
  const head = document.getElementById('headRight'), key = document.getElementById('keyBtn');
  head.insertBefore(btn, key || document.getElementById('themeBtn'));
}
