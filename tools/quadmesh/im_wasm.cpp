// Instant Meshes as a WebAssembly library: a triangle mesh in, a field-aligned quad mesh out.
// Mirrors batch.cpp (batch_process) with the optimizer run in place instead of on a thread.
#include "common.h"
#include "dedge.h"
#include "subdivide.h"
#include "meshstats.h"
#include "hierarchy.h"
#include "field.h"
#include "normal.h"
#include "extract.h"
#include "adjacency.h"
#include <set>
#include <cstdio>
#include <cstdlib>
#include <Eigen/Eigenvalues>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
extern "C" __attribute__((import_module("env"), import_name("progress"))) void js_progress(int stage, float frac);
extern "C" __attribute__((import_module("env"), import_name("fail"))) void js_fail(const char *msg);

int nprocs = 1;
[[noreturn]] void im_fail(const std::string &msg) { js_fail(msg.c_str()); abort(); }

extern void freeze_ivars_orientations(MultiResolutionHierarchy &mRes, int level, bool extrinsic, int rosy);
extern void freeze_ivars_positions(MultiResolutionHierarchy &mRes, int level, bool extrinsic, int posy);

extern VectorXf *g_im_sizing;
extern Float g_im_sizing_factor;

/**
 * MeshForge's sizing field: a target edge length per vertex, so quads go where the shape needs them
 * (fingers, ears, the face) and stay large on broad, flat areas (a torso, an apron).
 * Curvature is measured at the scale of the quads (PCA of the surface patch within R): fine surface
 * texture (wrinkles, noise) barely registers, a finger's tube does. Then the field is limited to
 * change gently over the surface and scaled so the face count comes out at `faces`.
 */
static float g_sz_R = 1.0f, g_sz_lo = 6.0f, g_sz_hi = 2.0f, g_sz_grade = 0.4f, g_sz_gamma = 1.6f;
EXPORT(im_set_sizing) void im_set_sizing(float R, float lo, float hi, float grade, float gamma) { g_sz_R = R; g_sz_lo = lo; g_sz_hi = hi; g_sz_grade = grade; g_sz_gamma = gamma > 0 ? gamma : 1.0f; }

static VectorXf sizing_field(const MatrixXu &F, const MatrixXf &V, const VectorXf &A, int faces, float adapt) {
    const uint32_t n = V.cols();
    double area = 0; for (uint32_t i = 0; i < n; i++) area += A[i];
    const Float s0 = std::sqrt(area / std::max(1, faces));
    VectorXf S(n); S.setConstant(s0);
    if (adapt <= 0) return S;
    // vertex adjacency (CSR)
    std::vector<uint32_t> deg(n + 1, 0);
    for (uint32_t f = 0; f < F.cols(); f++) for (int k = 0; k < 3; k++) deg[F(k, f)] += 2;
    std::vector<uint32_t> off(n + 1, 0);
    for (uint32_t i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
    std::vector<uint32_t> nb(off[n]), fill(off.begin(), off.end() - 1);
    for (uint32_t f = 0; f < F.cols(); f++) for (int k = 0; k < 3; k++) {
        uint32_t a = F(k, f), b = F((k + 1) % 3, f), c = F((k + 2) % 3, f);
        nb[fill[a]++] = b; nb[fill[a]++] = c;
    }
    // curvature at the quads' scale
    const Float R = g_sz_R * s0, R2 = R * R;
    const Float lo = s0 / (1.f + g_sz_lo * adapt), hi = s0 * (1.f + g_sz_hi * adapt);
    std::vector<uint32_t> mark(n, UINT32_MAX), stack, patch;
    for (uint32_t i = 0; i < n; i++) {
        const Vector3f p = V.col(i);
        patch.clear(); stack.clear(); stack.push_back(i); mark[i] = i;
        while (!stack.empty() && patch.size() < 600) {
            uint32_t v = stack.back(); stack.pop_back(); patch.push_back(v);
            for (uint32_t e = off[v]; e < off[v + 1]; e++) {
                uint32_t w = nb[e];
                if (mark[w] == i) continue;
                mark[w] = i;
                if ((V.col(w) - p).squaredNorm() <= R2) stack.push_back(w);
            }
        }
        if (patch.size() < 5) { S[i] = hi; continue; }
        Vector3f mean = Vector3f::Zero(); Float wsum = 0;
        for (uint32_t v : patch) { mean += V.col(v) * A[v]; wsum += A[v]; }
        if (wsum <= 0) { S[i] = hi; continue; }
        mean /= wsum;
        Matrix3f C = Matrix3f::Zero();
        for (uint32_t v : patch) { Vector3f d = V.col(v) - mean; C += A[v] * d * d.transpose(); }
        C /= wsum;
        Eigen::SelfAdjointEigenSolver<Matrix3f> es(C);
        Vector3f ev = es.eigenvalues();  // ascending
        Float tot = ev.sum();
        Float sigma = tot > 0 ? std::max<Float>(0, ev[0]) / tot : 0;
        Float kappa = std::sqrt(28.f * sigma) / R;            // ~1/radius of the bend
        Float want = kappa > 0 ? 1.0f / kappa : hi;           // about six quads around a tube (before the 4x split)
        if (g_sz_gamma != 1.0f) want = s0 * std::pow(want / s0, g_sz_gamma);  // sharper contrast between detail and broad areas
        S[i] = std::min(hi, std::max(lo, want));
    }
    // a gentle field: neighbours differ by at most `grade` x their distance; then a light smoothing
    const Float grade = g_sz_grade;
    for (int pass = 0; pass < 64; pass++) {
        bool changed = false;
        for (int dir = 0; dir < 2; dir++)
            for (uint32_t k = 0; k < n; k++) {
                uint32_t i = dir ? n - 1 - k : k;
                for (uint32_t e = off[i]; e < off[i + 1]; e++) {
                    uint32_t j = nb[e];
                    Float lim = S[j] + grade * (V.col(i) - V.col(j)).norm();
                    if (S[i] > lim * 1.0001f) { S[i] = lim; changed = true; }
                }
            }
        if (!changed) break;
    }
    for (int it = 0; it < 2; it++) {
        VectorXf T = S;
        for (uint32_t i = 0; i < n; i++) {
            if (off[i] == off[i + 1]) continue;
            Float sum = std::log(S[i]); int c = 1;
            for (uint32_t e = off[i]; e < off[i + 1]; e++) { sum += std::log(S[nb[e]]); c++; }
            T[i] = std::exp(sum / c);
        }
        S = T;
    }
    // the face count: sum of area / size^2 should be `faces`
    double want = 0; for (uint32_t i = 0; i < n; i++) want += A[i] / (double) (S[i] * S[i]);
    const Float f = (Float) std::sqrt(want / std::max(1, faces));
    S *= f;
    return S;
}

static MatrixXf g_O;
static MatrixXu g_F;
static float g_scale = 0;

static void run_field(MultiResolutionHierarchy &mRes, bool orient, bool extrinsic, int rosy, int posy, int stage) {
    const int levelIterations = 6;
    uint32_t ops = 0;
    auto progress = [&](uint32_t n) { ops += n; js_progress(stage, std::min(1.f, ops / (float) (mRes.totalSize() * levelIterations))); };
    int level = mRes.levels() - 1, it = 0;
    if (orient) mRes.setFrozenQ(false); else mRes.setFrozenO(false);
    while (true) {
        bool last = ++it >= levelIterations;
        if (orient) {
            optimize_orientations(mRes, level, extrinsic, rosy, progress);
            if (level > 0 && last) {
                int i = level - 1;
                const MatrixXf &src = mRes.Q(i + 1); const MatrixXu &toUpper = mRes.toUpper(i);
                MatrixXf &dst = mRes.Q(i); const MatrixXf &N = mRes.N(i);
                for (uint32_t j = 0; j < (uint32_t) src.cols(); ++j)
                    for (int k = 0; k < 2; ++k) {
                        uint32_t d = toUpper(k, j);
                        if (d == INVALID) continue;
                        Vector3f q = src.col(j), n = N.col(d);
                        dst.col(d) = q - n * n.dot(q);
                    }
            }
            if (level == 0 && last) mRes.setIterationsQ(mRes.iterationsQ() + 1);
        } else {
            optimize_positions(mRes, level, extrinsic, posy, progress);
            if (level > 0 && last) {
                int i = level - 1;
                const MatrixXf &src = mRes.O(i + 1); MatrixXf &dst = mRes.O(i);
                const MatrixXf &N = mRes.N(i); const MatrixXf &V = mRes.V(i); const MatrixXu &toUpper = mRes.toUpper(i);
                for (uint32_t j = 0; j < (uint32_t) src.cols(); ++j)
                    for (int k = 0; k < 2; ++k) {
                        uint32_t d = toUpper(k, j);
                        if (d == INVALID) continue;
                        Vector3f o = src.col(j), n = N.col(d), v = V.col(d);
                        o -= n * n.dot(o - v);
                        dst.col(d) = o;
                    }
                if (i == 0) mRes.setIterationsO(mRes.iterationsO() + 1);
            }
            if (level == 0 && last) mRes.setIterationsO(mRes.iterationsO() + 1);
        }
        if (last) {
            if (--level < 0) {
                if (orient) { if (!mRes.frozenQ()) freeze_ivars_orientations(mRes, 0, extrinsic, rosy); mRes.propagateSolution(rosy); }
                else if (!mRes.frozenO()) freeze_ivars_positions(mRes, 0, extrinsic, posy);
                break;
            }
            it = 0;
        }
    }
}

EXPORT(im_malloc) void *im_malloc(uint32_t bytes) { return malloc(bytes); }
EXPORT(im_free) void im_free(void *p) { free(p); }

/**
 * V: nv*3 floats, F: nf*3 indices (a welded triangle mesh). target: wanted face count.
 * crease: crease angle in degrees (<0 = smooth normals), pureQuad: 1 = all quads,
 * boundaries: 1 = align to open edges, smooth: smoothing passes on the result, extrinsic: 1 = extrinsic field.
 * Returns the number of output faces (0 on failure). Then im_out_* give the result.
 */
EXPORT(im_run) int im_run(const float *Vin, int nv, const uint32_t *Fin, int nf, int target, float crease,
                          int pureQuad, int boundaries, int smooth, int extrinsic_, float adapt) {
    const int rosy = 4, posy = 4;
    bool extrinsic = extrinsic_ != 0, deterministic = true;
    MatrixXu F(3, nf);
    MatrixXf V(3, nv), N;
    VectorXf A;
    for (int i = 0; i < nf * 3; ++i) F.data()[i] = Fin[i];
    for (int i = 0; i < nv * 3; ++i) V.data()[i] = Vin[i];
    std::set<uint32_t> crease_in, crease_out;
    MeshStats stats = compute_mesh_stats(F, V, deterministic);
    int face_count = std::max(16, target);
    Float face_area = stats.mSurfaceArea / face_count;
    Float scale = std::sqrt(face_area);
    g_scale = scale;
    js_progress(0, 0);
    MultiResolutionHierarchy mRes;
    VectorXf S;
    {
        VectorXu V2E, E2E;
        VectorXb boundary, nonManifold;
        if (adapt > 0) {
            // the sizing field on the input, then split the edges that are long for their spot
            build_dedge(F, V, V2E, E2E, boundary, nonManifold);
            VectorXf A0;
            compute_dual_vertex_areas(F, V, V2E, E2E, nonManifold, A0);
            S = sizing_field(F, V, A0, face_count, adapt);
            g_im_sizing = &S; g_im_sizing_factor = 0.5f;
            subdivide(F, V, V2E, E2E, boundary, nonManifold, scale / 2, deterministic);
            g_im_sizing = nullptr;
            scale = S.minCoeff() > 0 ? (Float) std::sqrt(stats.mSurfaceArea / face_count) : scale;
            g_scale = scale;
        } else if (stats.mMaximumEdgeLength * 2 > scale || stats.mMaximumEdgeLength > stats.mAverageEdgeLength * 2) {
            build_dedge(F, V, V2E, E2E, boundary, nonManifold);
            subdivide(F, V, V2E, E2E, boundary, nonManifold, std::min(scale / 2, (Float) stats.mAverageEdgeLength * 2), deterministic);
        }
        build_dedge(F, V, V2E, E2E, boundary, nonManifold);
        AdjacencyMatrix adj = generate_adjacency_matrix_uniform(F, V2E, E2E, nonManifold);
        if (crease >= 0 && adapt <= 0)
            generate_crease_normals(F, V, V2E, E2E, boundary, nonManifold, crease, N, crease_in);
        else
            generate_smooth_normals(F, V, V2E, E2E, nonManifold, N);
        compute_dual_vertex_areas(F, V, V2E, E2E, nonManifold, A);
        mRes.setE2E(std::move(E2E));
        mRes.setAdj(std::move(adj));
    }
    mRes.setF(std::move(F));
    mRes.setV(std::move(V));
    mRes.setA(std::move(A));
    mRes.setN(std::move(N));
    mRes.setScale(scale);
    if (adapt > 0) mRes.setS(std::move(S));
    mRes.build(deterministic);
    mRes.resetSolution();
    if (boundaries) {
        mRes.clearConstraints();
        for (uint32_t i = 0; i < 3 * mRes.F().cols(); ++i) {
            if (mRes.E2E()[i] == INVALID) {
                uint32_t i0 = mRes.F()(i % 3, i / 3), i1 = mRes.F()((i + 1) % 3, i / 3);
                Vector3f p0 = mRes.V().col(i0), p1 = mRes.V().col(i1), edge = p1 - p0;
                if (edge.squaredNorm() > 0) {
                    edge.normalize();
                    mRes.CO().col(i0) = p0; mRes.CO().col(i1) = p1;
                    mRes.CQ().col(i0) = mRes.CQ().col(i1) = edge;
                    mRes.CQw()[i0] = mRes.CQw()[i1] = mRes.COw()[i0] = mRes.COw()[i1] = 1.0f;
                }
            }
        }
        mRes.propagateConstraints(rosy, posy);
    }
    js_progress(1, 0);
    run_field(mRes, true, extrinsic, rosy, posy, 1);
    js_progress(2, 0);
    run_field(mRes, false, extrinsic, rosy, posy, 2);
    js_progress(3, 0);
    MatrixXf O_extr, N_extr, Nf_extr;
    std::vector<std::vector<TaggedLink>> adj_extr;
    extract_graph(mRes, extrinsic, rosy, posy, adj_extr, O_extr, N_extr, crease_in, crease_out, deterministic);
    MatrixXu F_extr;
    extract_faces(adj_extr, O_extr, N_extr, Nf_extr, F_extr, posy, mRes.scale(), crease_out, true, pureQuad != 0, nullptr, smooth);
    g_O = O_extr;
    g_F = F_extr;
    js_progress(4, 1);
    return (int) g_F.cols();
}
EXPORT(im_out_nv) int im_out_nv() { return (int) g_O.cols(); }
EXPORT(im_out_v) const float *im_out_v() { return g_O.data(); }
EXPORT(im_out_nf) int im_out_nf() { return (int) g_F.cols(); }
EXPORT(im_out_f) const uint32_t *im_out_f() { return g_F.data(); }
EXPORT(im_scale) float im_scale() { return g_scale; }
EXPORT(im_release) void im_release() { g_O.resize(0, 0); g_F.resize(0, 0); }

// debugging: the sizing field on a mesh (before subdivision), one value per vertex
static VectorXf g_dbgS;
EXPORT(im_debug_sizing) const float *im_debug_sizing(const float *Vin, int nv, const uint32_t *Fin, int nf, int faces, float adapt) {
    MatrixXu F(3, nf); MatrixXf V(3, nv);
    for (int i = 0; i < nf * 3; ++i) F.data()[i] = Fin[i];
    for (int i = 0; i < nv * 3; ++i) V.data()[i] = Vin[i];
    VectorXu V2E, E2E; VectorXb boundary, nonManifold; VectorXf A;
    build_dedge(F, V, V2E, E2E, boundary, nonManifold);
    compute_dual_vertex_areas(F, V, V2E, E2E, nonManifold, A);
    g_dbgS = sizing_field(F, V, A, faces, adapt);
    return g_dbgS.data();
}
