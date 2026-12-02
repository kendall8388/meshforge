// xatlas (Jonathan Young, MIT) as part of the same WebAssembly module: UV-unwrap a triangle mesh whose
// faces come in quad pairs (2k, 2k+1), keeping each pair in one chart.
#include "xatlas.h"
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <cstdio>
#include <cstdarg>
#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
namespace xatlas { namespace internal { namespace segment { extern int g_xaPairFaces; } } }
extern "C" __attribute__((import_module("env"), import_name("progress"))) void js_progress(int stage, float frac);

static xatlas::Atlas *g_atlas = nullptr;
static uint32_t *g_xref = nullptr, *g_index = nullptr;
static float *g_uv = nullptr;
static uint32_t g_nv = 0, g_ni = 0, g_w = 0, g_h = 0;

static bool onProgress(xatlas::ProgressCategory c, int pct, void *) { js_progress(10 + (int) c, pct / 100.f); return true; }

static void release() {
  free(g_xref); free(g_index); free(g_uv); g_xref = g_index = nullptr; g_uv = nullptr; g_nv = g_ni = 0;
  if (g_atlas) { xatlas::Destroy(g_atlas); g_atlas = nullptr; }
}

/** Returns the output vertex count (0 on failure). pairs: 1 = keep faces 2k/2k+1 together. */
EXPORT(xa_run) int xa_run(const float *pos, int nv, const uint32_t *idx, int ni, int resolution, int padding, int pairs, float maxCost) {
  release();
  xatlas::internal::segment::g_xaPairFaces = pairs & 1;
  xatlas::SetPrint(printf, (pairs & 2) != 0);
  g_atlas = xatlas::Create();
  xatlas::SetProgressCallback(g_atlas, onProgress, nullptr);
  xatlas::MeshDecl m;
  m.vertexCount = nv; m.vertexPositionData = pos; m.vertexPositionStride = 12;
  m.indexCount = ni; m.indexData = idx; m.indexFormat = xatlas::IndexFormat::UInt32;
  if (xatlas::AddMesh(g_atlas, m, 1) != xatlas::AddMeshError::Success) { release(); return 0; }
  xatlas::ChartOptions co;
  if (maxCost > 0) co.maxCost = maxCost;
  xatlas::PackOptions po;
  po.resolution = resolution; po.padding = padding; po.bilinear = true;
  xatlas::Generate(g_atlas, co, po);
  if (g_atlas->meshCount < 1 || g_atlas->atlasCount > 1) { release(); return 0; }
  const xatlas::Mesh &om = g_atlas->meshes[0];
  g_w = g_atlas->width; g_h = g_atlas->height;
  g_nv = om.vertexCount; g_ni = om.indexCount;
  g_xref = (uint32_t *) malloc(g_nv * 4); g_uv = (float *) malloc(g_nv * 8); g_index = (uint32_t *) malloc(g_ni * 4);
  for (uint32_t i = 0; i < g_nv; i++) {
    g_xref[i] = om.vertexArray[i].xref;
    g_uv[i * 2] = om.vertexArray[i].uv[0] / (float) g_w;
    g_uv[i * 2 + 1] = om.vertexArray[i].uv[1] / (float) g_h;
  }
  memcpy(g_index, om.indexArray, g_ni * 4);
  xatlas::Destroy(g_atlas); g_atlas = nullptr;
  return (int) g_nv;
}
EXPORT(xa_out_xref) const uint32_t *xa_out_xref() { return g_xref; }
EXPORT(xa_out_uv) const float *xa_out_uv() { return g_uv; }
EXPORT(xa_out_index) const uint32_t *xa_out_index() { return g_index; }
EXPORT(xa_out_ni) int xa_out_ni() { return (int) g_ni; }
EXPORT(xa_out_w) int xa_out_w() { return (int) g_w; }
EXPORT(xa_release) void xa_release() { release(); }
