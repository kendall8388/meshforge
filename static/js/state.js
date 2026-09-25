// Mutable state shared across modules (a module can't reassign another module's bindings).
export const S = {
  currentModel: null,
  mixer: null,
  activeAction: null,
  animClips: [],
  shownJobId: null,
  modelHeightUnits: 0,
  animPaused: false,
  selectedJob: null,
  statsOn: true,
  animSpeed: 1,
  scrubbing: false,
  poseMode: false,
  frameHook: null,  // optional per-frame callback (turntable recording)
};
