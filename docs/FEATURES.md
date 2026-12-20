# MeshForge feature guide

See [the current README](../README.md) for installation, MIT licensing and the
release audit. Prices are estimates. Check your fal account for actual charges.

Start with a photo or a prompt. Orbit the model in the browser and download a GLB.
Additional formats depend on the selected provider.

Generation runs on **fal.ai's** hosted GPUs. Image-to-3D models, selectable per job:

| Model | Best for | Approx. cost |
|---|---|---|
| **Rodin v2.5 Fast** (Hyper3D) | Cheapest drafts / iteration | $0.10 / gen |
| **Hunyuan 3D v3.1 Rapid** (Tencent) | Cheap Hunyuan drafts, optional PBR | $0.225 base, +$0.15 PBR |
| **TRELLIS 2** (Microsoft) | Fast, inexpensive, excellent geometry | $0.25 / $0.30 / $0.35 at 512 / 1024 / 1536 res |
| **Pixal3D** | High-fidelity geometry + realistic textures, vertex budget, clean remesh | $0.30 / gen at 1024, $0.42 at 1536 res |
| **Tripo H3.1** | Strong all-rounder, PBR by default | $0.30–0.40 / gen, +$0.20 detailed geometry, +$0.05 quad |
| **Hunyuan 3D v3.1 Pro** (Tencent) | Premium quality, true PBR materials | $0.375 base, +$0.15 PBR |
| **Hunyuan3D v3** (Tencent) | Previous-gen Hunyuan (same price as v3.1 Pro) | $0.375 base, +$0.15 PBR |
| **Rodin v2.5** (Hyper3D) | Full-quality Rodin, detailed meshes | $0.40 / gen |
| **Meshy 6** | The Meshy.ai engine, production assets | $0.80 / gen |
| **Tripo P2** | Tripo's flagship, PBR by default | $1.10–1.30 / gen by texture quality |
| **Meshy 7.1** | Earlier Meshy engine | $1.20 / gen textured |
| **Meshy T3 Preview** | Quad or triangle mesh, optional humanoid rig and clip | $0.40 bare, $0.80 textured, $1.00 at 8K |
| **Meshy 7.5** | Up to four views, Ultra geometry (+$0.20), low-poly copy (+$0.40), optional rig and clip | $0.80 bare, $1.20 textured, $1.40 at 8K |
| **Tripo H3.5** | Up to four views, detailed geometry (+$0.15) | $0.30 bare, $0.40–$0.60 textured |
| **Meshy T2.5** | Separated parts, up to 30,000 triangles, optional rig and clip | $0.20 bare, $0.60 textured |
| **Hunyuan 3D v3.6** | Strict face count, PBR, textures up to 8K | $0.60 bare or $1.40 textured for one image, $0.80 or $2.00 for text or multiple views |
| **Hyper3D Low Poly** | 200–10,000 faces, optional creature rig | $0.20 |

**Tools for existing models** appear below the viewer.

| Action | What it does | Approx. cost |
|---|---|---|
| **☁ Rig / Animate** (Meshy) | Auto-rig a humanoid (skeleton + skin weights), optionally apply clips from Meshy's full 671-clip motion library — searchable by name/category with hover GIF previews in the dialog. Rigged/animated GLB + FBX out; clips play in the viewer with speed control and timeline scrubbing. | $0.20 rig + $0.12 per clip |
| **🔧 Remesh** (Meshy 5) | Retopologize to quads (animation-ready) or decimate triangles to a polycount budget. Shape and textures preserved. | $0.20 |
| **🎨 Retexture** (Meshy 5) | Repaint textures from a text style prompt, geometry unchanged. Optional PBR. | $0.30 |
| **Hyper3D Rigging** | Under Rig / Animate choose automatic, human, quadruped, bird, dragon, kaiju or a custom anatomy description. | $0.20 |
| **Hunyuan Motion** | On a rigged humanoid choose Motion, describe 0.5–12 seconds and keep the tab open. MeshForge saves the FBX in Downloads and tries to fit the clip. Save a copy to keep your edits. | $0.08 |
| **Meshy N1** | Under Retexture use a front-view PNG, JPEG or WebP for a 2K base color texture. | $0.30 |

**Making a model**

- **Image** groups models under Recommended, Budget, Game Ready, High Detail and Legacy.
- **Text → 3D** sends the prompt directly to one of the six new generators above.
- **Generate → Rig → Animate** is available under Output on Meshy T2.5, T3 Preview and 7.5. For a humanoid, choose Rig + animate, a skeleton and a clip. Check the total before running. Rigging adds $0.20 and the selected animation adds $0.12. Meshy 7.5 enables remeshing for rigs. For T3 quads, download the OBJ or FBX. The viewer uses triangles.

- **Concepts** turns a prompt into 1–4 concept images
  (FLUX.2 flash ≈ $0.005 each, or Nano Banana $0.039 each), optionally tuned
  for 3D (plain background, whole object). Pick one and generate as usual,
  so you only pay for 3D once the image looks right.
- **Extra photos:** add left / back / right views of the same object for
  sharper backs and sides. Meshy 7.1 and 7.5, Tripo H3.1 and H3.5, Hyper3D Low Poly and Rodin take them at no
  extra cost; Hunyuan 3D Pro / v3 add $0.15. Tripo reads them in order
  (left → back → right), so a missing view skips the later ones.
- **Batch:** select or drop several images to start one model per image.

**🎞 Sprite sheets** (button under the viewer, rendered in the browser, free):
turn any model into 2D sprites for Godot, Unity and other engines.

- **Views:** side-scroller (right, or right + left), top-down and isometric
  (1, 4, 8, 16 or 32 directions, or 6 for pointy- / flat-top hex grids;
  iso at 30° = 2:1 pixel iso, 35.26° = true iso), **item icons** (3/4 or
  front, each item filling its cell, optional rounded / circle background
  tile) and **portraits** (head-and-shoulders crop for dialogue). All
  orthographic with fixed screen-space lighting and adjustable tilt. Dense
  rings and hex sets name directions by angle (`a022_5` = 22.5° clockwise
  from facing the camera); sprites.json lists every angle.
- **Spin animation:** still objects can turn on a turntable (coins,
  pickups, power-ups) with a chosen frame count and turn time.
- **Asset packs:** tick several views under "In the zip" to render
  side-scroller, top-down and isometric in one go: one folder per view, each
  with its own directions, tilt, sheets, engine files and README.
- **Static props:** models without animations get one frame per direction,
  and top-down / isometric add a single-view option for props. When a model
  holds several separate objects (e.g. four loot piles in one generation),
  MeshForge finds them and renders each as its own sprite: rename or skip
  them in the list, and keep their relative sizes or fit each to its cell.
- **Multi-model packs:** "+ Add models from library" puts other models in
  the same zip, rendered with the same settings and one consistent scale
  (every model normalised, with a per-model "size ×" to set relative sizes).
  Characters and props can share a pack.
- **Animation:** any of the model's clips (rig it first), 4–24 frames each,
  root motion removed so walk cycles stay in place. Framing is measured over
  every frame and direction, so the character never shifts or rescales and the
  feet sit on the same pixel.
- **Bring animations in:** "+ Add animations" under a rigged model's sheets
  adds clips from the model's own extra files (Meshy's bonus walk / run),
  your other rigged models, the saved clip library, or a **GLB / glTF / FBX
  from your computer** — e.g. Mixamo downloads, straight in, no Blender.
  Clips made for a different skeleton (another rig, Mixamo, Unreal, Blender
  Rigify, VRM) are **retargeted**: bones are matched by role, the limbs are
  lined up with the source's rest pose (T-pose vs A-pose), and hip motion is
  scaled to the leg length. Added clips are sized and grounded like the
  model's own animation, so every sheet in a pack shares one scale and floor.
  Retargeted sheets are marked ↺ in the list.
- **Safety rails:** renders that would need more memory than a browser tab
  can hold (or images over 16384px) are blocked up front with a suggestion;
  a lost GPU context stops cleanly with an explanation and recovers on the
  next try; the viewer never swaps models underneath the open dialog.
- **Output:** 32 / 48 / 64 / 128 / 256 / 512 px cells (any combination), lit, toon or
  flat shading, optional pixel-art mode (hard edges, 8–64 colours shared by
  the whole pack, outline), optional ground shadow. Grid sheets (rows =
  directions, columns = frames) or a **packed atlas** (trimmed frames with
  offsets kept, so pivots don't move). Every zip has a Godot 4 `SpriteFrames`
  `.tres`, pre-sliced Unity `.meta` files with pivots at the feet,
  TexturePacker JSON, sprites.json and a README with import steps.
- **Extras:** **normal maps** for 2D lighting (wired in as Unity's
  `_NormalMap` and a Godot `CanvasTexture`), **collision shapes** traced from
  the silhouettes (Unity custom physics shapes, Godot
  `ConvexPolygonShape2D`, outlines in sprites.json), **colour variants**
  (hue / saturation / lightness, optionally only for colours near a picked
  one, e.g. gold → silver while gems stay put) and a **preview image** of the
  whole pack for store pages.

**Exports and captures** (⬇ Downloads menu, converted in the browser, free):
OBJ (current pose), USDZ for AR Quick Look on iPhone/iPad, **STL for 3D
printing** (millimetre sizing, Z-up, placed on the bed, with a hole /
non-manifold check), a transparent PNG snapshot at 2× resolution, and a
6-second turntable video (MP4 or WebM, depending on the browser).

## Setup (one time, ~5 minutes)

1. **Install Python 3.10+** if you don't have it (`python3 --version` to check).

2. **Install dependencies:**
   ```bash
   cd meshforge
   pip install -r requirements.txt
   ```

3. **Get a fal.ai API key:**
   - Create an account at https://fal.ai
   - Add a payment method (you're billed per generation, no subscription)
   - Create a key at https://fal.ai/dashboard/keys

4. **Configure the key:**
   ```bash
   cp .env.example .env
   # then edit .env and paste your key:  FAL_KEY=key_id:key_secret
   ```

5. **Optional — show your fal balance in the header:** fal only shares the
   wallet balance with an **Admin** API key. Create one at
   https://fal.ai/dashboard/keys (scope: Admin) and add
   `FAL_ADMIN_KEY=key_id:key_secret` to `.env`. MeshForge only uses it to read
   the balance, and warns before a run that costs more than you have left.

## Run it

```bash
uvicorn app:app --port 8000
```

Open **http://localhost:8000** — drop in an image (or paste one with Ctrl+V),
pick a model, hit Generate. The button shows the estimated cost for the
current model + options before you commit.
A minute later the textured model appears in the viewer. Everything you generate
is saved to the `data/` folder and shows up in the Library panel, surviving
restarts.

**No API key yet?** The app runs in **mock mode** automatically (yellow badge in
the header) — the full UI works and shows a sample model, it just doesn't call
the paid API. Great for kicking the tires.

## Browser edition (keyframe.it.com/meshforge)

The same front end also runs with no server at all, as published on
https://www.keyframe.it.com/meshforge:

- `static/js/web/boot.js` is its entry point (instead of `js/main.js`). It answers the app's
  `/api/...` calls in the page with `js/web/backend.js`, a browser port of `app.py` +
  `providers.py` (keep `js/web/providers.js` in step with `providers.py`).
- Visitors paste their **own** fal.ai key (🔑 in the header, `js/web/keyui.js`). It stays in
  their browser and goes only to fal.ai, which accepts calls straight from a web page. Without
  a key the app runs in demo mode with the sample model.
- The library is IndexedDB (`js/web/db.js`); `static/web-sw.js` serves its files to `<img>`,
  texture loads and download links under the same URLs the server uses.
- Paid jobs save fal's queue handle as soon as fal accepts them, so closing the tab mid-run
  reconnects on the next visit instead of losing the result.
- On keyframe.it.com the sprite dialog can also open the sheets in Sprite Puppeteer
  (`js/web/puppeteer.js`).

The local edition is unchanged: `uvicorn app:app` still serves `static/index.html` with
`js/main.js`. Keyframe.it keeps a copy of `static/` + `assets/` in its `meshforge-source/`.

## Rigging, AI animation and agents (no Blender needed)

- **🦴 Rig it** (free): pick a skeleton template (humanoid, quadruped, chain), drag the joints into
  place (or **✨ Place joints with AI**, which looks at the model from the front and side), paint over
  a held weapon or shield to give it its own rigid bone, then **Bind** — skin weights are worked out
  automatically (nearest bone the skin can "see", soft joints). Test pose, paint weights, save to the
  library. Prop bones also work on Meshy rigs.
- **✨ AI animate**: describe a move ("overhead axe chop", "victory cheer"); a language model keyframes
  it on the open rig, you refine it in plain words. Uses your Anthropic key (stored in the browser,
  shared with Keyframe.it's AI tools) or fal.ai's model router (`POST /api/llm`, the server's FAL_KEY).
  Optional self-check: the model looks at frames of its result and fixes them.
- **Agents**: everything is scriptable through `window.meshforge` (see `static/js/agent.js`, and the
  "MeshForge for AI agents" section of keyframe.it.com/llms.txt). The keyframe-mcp connector exposes it
  as `meshforge_*` tools. Animations are written in character space (+x right, +y up, +z forward):
  bones `aim` along a direction or `rot` by yaw/pitch/roll; feet stay on the floor automatically.
- Edited, rigged or animated models are saved back to the library (`POST /api/import` with a label;
  `PUT /api/jobs/{id}/model` updates a model MeshForge saved before — never a generated one).

Code: `pose.js` (spec → clip, measurements), `rig.js` / `rigui.js` (rigging), `aianim.js` (AI animator),
`shots.js` (renders and contact sheets), `persist.js` (export / save), `agent.js` (scripting API).

## Project layout

```
app.py              FastAPI server: jobs, library, clips, balance, file downloads
providers.py        fal.ai client: models, prices, request payloads, queue polling
static/index.html   page markup
static/css/app.css  styles (dark + light theme tokens)
static/js/          ES modules, no build step:
  main.js           entry point + global shortcuts
  state.js          state shared across modules
  util.js           helpers ($, toast, confirm dialog, storage)
  viewer.js         three.js scene, lighting, wireframe, render loop
  model.js          load / show / dispose models
  inspect.js        stats, texture-map inspector, PBR maps
  generate.js       input (image / batch / extra views / text concepts), model picker, cost
  library.js        library list, rename, downloads, import
  anim.js editor.js animation playback and the animation editor
  anim-import.js    loading GLB / FBX animations, bone matching and retargeting
  actions.js        rig / remesh / retexture dialogs
  export.js         OBJ / USDZ / print STL exports, snapshot, turntable video
  sprites.js        sprite sheet dialog + render pipeline (packs, variants, layout, zip)
  sprite-opts.js    sprite views, directions, saved settings
  sprite-render.js  posing, framing, object splitting, off-screen render stage
  sprite-post.js    pixel art, normal maps, recolouring, collision tracing, atlas packing
  sprite-formats.js Godot / Unity / TexturePacker / README / preview-image writers
  header.js viewerui.js  theme, balance, viewer toolbar
```

## Tips

- **Paid jobs aren't lost.** Once fal.ai accepts a job, MeshForge saves its
  queue handle. If the server restarts (or your connection drops) mid-run, it
  reconnects and downloads the result instead of marking it failed — no
  second charge. Jobs that fail for real show fal's actual error message
  (bad key, no object detected, …) and get a **↻ Retry** button in the library.
- **Spend tally:** the Library header shows an estimate of what your finished
  jobs cost, from list prices (hover a job for its own estimate). Your fal.ai
  dashboard has the exact bill.
- **Settings stick:** your last model, its options, the lighting panel and the
  light/dark theme (☀/☾ in the header) are remembered per browser. Esc closes
  panels and dialogs; Ctrl+Enter generates.
- **Surface views:** the ◐ menu over the viewer (or **V**) switches between
  textured, clay (shape only), normals, and a UV checker for spotting
  stretched or badly split UVs.
- **Wireframe:** the ▦ button over the viewer (or **W**) shows the mesh
  topology: wires over the shaded model, or wires only (hidden-line). Wire
  opacity is in the ☀ Lighting panel. Wires follow animations and pose edits,
  which is handy for judging a Remesh or deformation around joints.
- **Rename** library items with the ✎ button, a double-click on the name, or
  F2. Clear the name to restore the original. Downloads are named after the
  item, e.g. `Goblin Warrior - Meshy Rig + Animate - Rigged character.fbx`.

- **Input images:** a single object on a clean/plain background works best.
  Front-facing or 3/4 view. PNG with transparency is ideal.
- **TRELLIS 2 first, Hunyuan for keepers.** Iterate cheaply with TRELLIS 2,
  then re-run the winner through Hunyuan 3D v3.1 Pro with PBR for the final asset.
- **Formats:** GLB downloads always; OBJ when the model provides it. GLB opens
  directly in Blender, Unity, Unreal, and Windows 3D Viewer. Need FBX/STL?
  Blender converts in two clicks (File → Export).
- **Seed:** set a seed to get reproducible geometry across runs.
- **Lighting:** the ☀ Lighting button (top-right of the viewer) opens studio
  controls — environment presets (Studio / Softbox / Sunset / Lights only),
  exposure, an adjustable key light (intensity, angle, height, color), fill
  light, backgrounds, and grid/wireframe/auto-spin toggles.
- **Faceted look?** Set Shading → Smooth in the lighting panel to recompute
  vertex normals in the viewer (display-only, free). If the silhouette itself
  is blocky, that's real geometry — use 🔧 Remesh, or generate at a higher
  polycount.
- **PBR rendering:** the viewer renders with soft shadows, max-anisotropy
  texture filtering, and selectable tone mapping (ACES / AgX / Linear).
  When a model ships separate PBR maps (Meshy does: base color, metallic,
  roughness, normal), they're downloaded as `tex_*` files, offered as
  downloads, and auto-applied to any material slot the GLB left empty.
  The ⓘ Stats "Maps" row shows exactly which map types are active.
- **Animation editor (🎬 Edit in the playback bar):** trim a clip to an
  in/out range or bake a retimed copy; rename/duplicate/delete clips; toggle
  a skeleton overlay and **click any yellow joint in the viewport** to select
  its bone — a rotate gizmo appears (sliders work too); key the current pose
  **into the playing clip** at the playhead, or capture poses on a keyframe
  timeline and build them into a brand-new clip; then export the model with
  all edited clips as a GLB. Not a curve editor — for IK and graph editing
  use Blender on the exported file.
- **Face & items:** the editor's *Face / morph targets* section shows a
  slider per blendshape (mouth, eyes, expressions) for any model that has
  them — live during playback, captured into keyframes, and keyable into
  existing clips. Generated models don't ship blendshapes; sculpt shape keys
  in Blender and re-import to unlock them. *Items / attachments* sockets a
  GLB prop onto any bone (click a hand joint → Attach): it rides that bone
  through every clip, is adjustable with move/rotate/scale gizmos, and is
  included in GLB exports.
- **Clip library — free animation reuse:** every Meshy-rigged model shares
  the same canonical skeleton, so a clip bought once replays on ALL your
  rigged characters. In the editor: 💾 saves the playing clip server-side
  (`data/clips/`), and any saved clip can be applied to whatever rigged model
  is in the viewer. "📂 Import clips from a GLB / FBX file" pulls animations
  out of any GLB, glTF or FBX — Mixamo downloads (thousands, free) and CC0
  packs work directly: clips for a different skeleton are retargeted to the
  rig. If the skeletons can't be matched, a bone-name check warns before
  applying the clip as it is.
- **Map inspector:** the 🗺 Maps button lists every texture map on the
  displayed model with a live thumbnail and resolution — click a thumbnail
  to examine it full-size, untick a map to toggle it off, and drag its
  influence slider (0–2×, 1 = as authored) to dial that map's contribution
  up or down: normal-map strength, AO depth, albedo brightness,
  metallic/roughness factors, emissive intensity. Display-only; the file
  itself is never modified.
- **Stats:** the ⓘ Stats readout (top-left of the viewer) shows triangle /
  vertex counts, materials, real-world dimensions, animation clips, and file
  size for the displayed model — handy for picking a remesh target.
- **Re-import models:** "+ Import GLB" in the Library panel (or drop a .glb
  straight onto the viewer) adds a previously downloaded model back into your
  library — handy after cleaning up `data/` or moving between machines.

- **Rigging tips:** rigging expects a humanoid character with clearly defined
  limbs, ideally in T- or A-pose. The skeleton is detected automatically —
  the API has no manual joint markers — so the two inputs that guide it are
  **height** (pre-filled from the model's measured bounding box; correct it
  if the model isn't real-world scale) and **facing**: the character must
  face +Z, shown as a yellow FRONT arrow in the viewer while the rig dialog
  is open. If it faces the wrong way, pick a rotation in the dialog — it
  previews live and gets baked into the GLB before upload. For manual
  marker-guided rigging (wrists/chin/knees), export the GLB and use Adobe
  Mixamo (free), then bring the FBX into your engine.

## How it works

`app.py` is a small FastAPI server. When you hit Generate it uploads your image
(as a data URI) to fal.ai's queue API, polls until the GPU job finishes,
downloads the GLB (plus thumbnail/OBJ when available) into `data/jobs/<id>/`,
and the browser renders it with Three.js. Your API key stays on the server and
is sent only to fal.ai's API endpoints; it is not sent to the browser or CDN
file transfers. The browser talks to the local server.
