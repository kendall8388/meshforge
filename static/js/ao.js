// Ambient occlusion: the soft darkening in creases, armpits, under armour plates and where the
// feet meet the ground that Blender's Eevee and Cycles give a model. Screen-space, with N8AO
// (vendor/jsm/libs, CC0) inside a three.js EffectComposer; loaded only when AO is switched on.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { N8AOPass } from 'three/addons/libs/N8AO.module.js';

/**
 * An AO renderer for one WebGLRenderer + scene + camera.
 * opts: { quality: 'Low'|'Medium'|'High', halfRes, smaa (antialias after, for a live view) }
 * render({ radius, intensity }) draws to the renderer's canvas, tone-mapped like a plain render.
 */
export function createAO(renderer, scene, camera, opts = {}) {
  const size = renderer.getSize(new THREE.Vector2()), pr = renderer.getPixelRatio();
  const rt = new THREE.WebGLRenderTarget(Math.max(1, size.x * pr), Math.max(1, size.y * pr), { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, rt);
  const pass = new N8AOPass(scene, camera, Math.max(1, size.x * pr), Math.max(1, size.y * pr));
  pass.setQualityMode(opts.quality || 'Medium');
  const c = pass.configuration;
  c.gammaCorrection = false;           // OutputPass tone-maps and encodes, as a plain render would
  c.halfRes = !!opts.halfRes;
  c.depthAwareUpsampling = true;
  c.screenSpaceRadius = false;
  c.distanceFalloff = 1.0;
  c.color = new THREE.Color(0, 0, 0);
  composer.addPass(pass);
  composer.addPass(new OutputPass());
  let smaa = null;
  if (opts.smaa) { smaa = new SMAAPass(size.x * pr, size.y * pr); composer.addPass(smaa); }
  return {
    pass,
    setSize(w, h, ratio = renderer.getPixelRatio()) {
      composer.setPixelRatio(ratio);
      composer.setSize(w, h);
    },
    render({ radius = 0.1, intensity = 2.5 } = {}) {
      c.aoRadius = radius;
      c.intensity = intensity;
      composer.render();
    },
    dispose() { composer.dispose?.(); rt.dispose(); pass.dispose?.(); smaa?.dispose?.(); },
  };
}
