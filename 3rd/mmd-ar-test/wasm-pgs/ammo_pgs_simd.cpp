// Freestanding zero-dependency C++ WASM SIMD 6-DoF PGS Rigid-Body Solver for MMD (PMX)
// Exact Bullet-style per-axis effective mass (including r x u rotational inertia terms!)
#include <stdint.h>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

static inline float f_abs(float x) { return __builtin_fabsf(x); }
static inline float f_sqrt(float x) { return x > 0.0f ? __builtin_sqrtf(x) : 0.0f; }
static inline float f_min(float a, float b) { return a < b ? a : b; }
static inline float f_max(float a, float b) { return a > b ? a : b; }
static inline float f_clamp(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }

static inline float f_exp_neg(float x) {
    if (x <= 0.0f) return 1.0f;
    if (x > 10.0f) return 0.0f;
    float x2 = x * x;
    return 1.0f / (1.0f + x + 0.5f * x2 + 0.16666667f * x2 * x + 0.04166667f * x2 * x2);
}

static inline float f_sin(float x) {
    const float TWO_PI = 6.28318530718f;
    const float INV_TWO_PI = 0.15915494309f;
    x -= __builtin_floorf(x * INV_TWO_PI + 0.5f) * TWO_PI;
    const float B = 1.27323954474f;
    const float C = -0.40528473456f;
    float y = B * x + C * x * f_abs(x);
    return 0.225f * (y * f_abs(y) - y) + y;
}

struct Vec3 { float x, y, z; };
struct Quat { float x, y, z, w; };

static inline Vec3 v_add(Vec3 a, Vec3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
static inline Vec3 v_sub(Vec3 a, Vec3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
static inline Vec3 v_mul(Vec3 a, float s) { return {a.x * s, a.y * s, a.z * s}; }
static inline float v_dot(Vec3 a, Vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline Vec3 v_cross(Vec3 a, Vec3 b) {
    return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}
static inline Vec3 q_rot(Quat q, Vec3 v) {
    float tx = 2.0f * (q.y * v.z - q.z * v.y);
    float ty = 2.0f * (q.z * v.x - q.x * v.z);
    float tz = 2.0f * (q.x * v.y - q.y * v.x);
    return {v.x + q.w * tx + (q.y * tz - q.z * ty),
            v.y + q.w * ty + (q.z * tx - q.x * tz),
            v.z + q.w * tz + (q.x * ty - q.y * tx)};
}
static inline Vec3 q_rot_inv(Quat q, Vec3 v) { return q_rot({-q.x, -q.y, -q.z, q.w}, v); }
static inline Quat q_mul(Quat a, Quat b) {
    return {a.w * b.x + b.w * a.x + a.y * b.z - a.z * b.y,
            a.w * b.y + b.w * a.y + a.z * b.x - a.x * b.z,
            a.w * b.z + b.w * a.z + a.x * b.y - a.y * b.x,
            a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z};
}
static inline Quat q_norm(Quat q) {
    float l2 = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
    if (l2 < 1e-12f) return {0.0f, 0.0f, 0.0f, 1.0f};
    float inv = 1.0f / f_sqrt(l2);
    return {q.x * inv, q.y * inv, q.z * inv, q.w * inv};
}
static inline Quat q_nlerp(Quat a, Quat b, float t) {
    float d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    if (d < 0.0f) { b.x = -b.x; b.y = -b.y; b.z = -b.z; b.w = -b.w; }
    return q_norm({a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t});
}

// Transform vector by world-space inverse inertia tensor: R * diag(invI) * R^T * v
static inline Vec3 invI_world_mul(Quat q, const float* invI, Vec3 v) {
    Vec3 loc = q_rot_inv(q, v);
    loc.x *= invI[0]; loc.y *= invI[1]; loc.z *= invI[2];
    return q_rot(q, loc);
}

static constexpr int MAX_BODIES = 2048;
static constexpr int MAX_JOINTS = 4096;
static constexpr int MAX_COLLIDERS = 256;
static constexpr int MAX_CONTACTS = 4096;

alignas(16) static float g_pos[MAX_BODIES * 4];
alignas(16) static float g_quat[MAX_BODIES * 4];
alignas(16) static float g_vel[MAX_BODIES * 4];
alignas(16) static float g_ang[MAX_BODIES * 4];
alignas(16) static float g_shape[MAX_BODIES * 4];
alignas(16) static float g_invI[MAX_BODIES * 4];
alignas(16) static int32_t g_meta[MAX_BODIES * 4];
alignas(16) static float g_fric[MAX_BODIES];

alignas(16) static float g_anchorPrevPos[MAX_BODIES * 4];
alignas(16) static float g_anchorCurrPos[MAX_BODIES * 4];
alignas(16) static float g_anchorPrevQuat[MAX_BODIES * 4];
alignas(16) static float g_anchorCurrQuat[MAX_BODIES * 4];

alignas(16) static int32_t g_jIds[MAX_JOINTS * 2];
alignas(16) static float g_jLocA[MAX_JOINTS * 4];
alignas(16) static float g_jLocB[MAX_JOINTS * 4];
alignas(16) static float g_jQA[MAX_JOINTS * 4];
alignas(16) static float g_jQB[MAX_JOINTS * 4];
alignas(16) static float g_jLinLo[MAX_JOINTS * 4];
alignas(16) static float g_jLinHi[MAX_JOINTS * 4];
alignas(16) static float g_jAngLo[MAX_JOINTS * 4];
alignas(16) static float g_jAngHi[MAX_JOINTS * 4];
alignas(16) static float g_jSprLin[MAX_JOINTS * 4];
alignas(16) static float g_jSprAng[MAX_JOINTS * 4];

// Precomputed per-axis Bullet constraint rows (exact effective mass with r x u & world invI!)
struct SolverRow {
    int32_t a4, b4;
    float nx, ny, nz;             // linear Jacobian axis (0 for pure angular rows)
    float rAxnx, rAxny, rAxnz;    // rA x n (for angular velocity dot)
    float rBxnx, rBxny, rBxnz;    // rB x n
    float iAx, iAy, iAz;          // invI_A_world * (rA x n)  (or invI_A_world * axis for angular)
    float iBx, iBy, iBz;          // invI_B_world * (rB x n)
    float mA, mB;                 // 0 for angular rows or non-type1
    float invEff;                 // 1 / (mA + mB + (rAxn).iA + (rBxn).iB + cfm)
    float rhs, lo, hi, lam;
    uint8_t isAng;
};
static constexpr int MAX_ROWS = MAX_JOINTS * 6;
static SolverRow g_rows[MAX_ROWS];

static int32_t g_kinIdx[MAX_COLLIDERS];
alignas(16) static float g_kinMinX[MAX_COLLIDERS];
alignas(16) static float g_kinMaxX[MAX_COLLIDERS];
alignas(16) static float g_kinMinY[MAX_COLLIDERS];
alignas(16) static float g_kinMaxY[MAX_COLLIDERS];
alignas(16) static float g_kinMinZ[MAX_COLLIDERS];
alignas(16) static float g_kinMaxZ[MAX_COLLIDERS];

struct Contact {
    int32_t d4, c4;
    float nx, ny, nz;
    float vx, vy, vz;             // 碰撞体表面接触速度 v_c + omega_c x r_c
    float bias, invM, fric, lamN;
};
static Contact g_contacts[MAX_CONTACTS];

// 计算动态刚体球心 pW 到 Kinematic 碰撞体 c4 的带符号距离、世界法线及接触臂 rC
// signedDist < 0 表示穿透深度 (-signedDist)，>= 0 表示表面间隙
static inline float compute_kin_sdf(
    Vec3 pW, float dynR, int32_t c4,
    Vec3& outNW, Vec3& outRC
) {
    Vec3 cPos = {g_pos[c4+0], g_pos[c4+1], g_pos[c4+2]};
    Quat cQuat = {g_quat[c4+0], g_quat[c4+1], g_quat[c4+2], g_quat[c4+3]};
    Vec3 loc = q_rot_inv(cQuat, {pW.x - cPos.x, pW.y - cPos.y, pW.z - cPos.z});
    int32_t cShape = g_meta[c4 + 1];
    float cw = g_shape[c4+0], ch = g_shape[c4+1], cd = g_shape[c4+2];
    Vec3 closest = {0.0f, 0.0f, 0.0f};
    Vec3 nLoc = {0.0f, 1.0f, 0.0f};
    float signedDist = 0.0f;

    if (cShape == 0) {
        // 球体碰撞体
        float d2 = v_dot(loc, loc);
        if (d2 > 1e-10f) {
            float dist = f_sqrt(d2);
            nLoc = v_mul(loc, 1.0f / dist);
            signedDist = dist - (dynR + cw);
        } else {
            nLoc = {0.0f, 1.0f, 0.0f};
            signedDist = -(dynR + cw);
        }
        closest = v_mul(nLoc, cw);
    } else if (cShape == 2) {
        // 胶囊碰撞体（沿局部 Y 轴）
        float halfH = ch * 0.5f;
        closest.y = f_clamp(loc.y, -halfH, halfH);
        Vec3 diff = v_sub(loc, closest);
        float d2 = v_dot(diff, diff);
        if (d2 > 1e-10f) {
            float dist = f_sqrt(d2);
            nLoc = v_mul(diff, 1.0f / dist);
            signedDist = dist - (dynR + cw);
        } else {
            // 落在胶囊中轴线上时沿径向推出，避免沿 Y 轴推入躯干
            nLoc = {1.0f, 0.0f, 0.0f};
            signedDist = -(dynR + cw);
        }
        closest = v_add(closest, v_mul(nLoc, cw));
    } else {
        // OBB 盒碰撞体
        closest.x = f_clamp(loc.x, -cw, cw);
        closest.y = f_clamp(loc.y, -ch, ch);
        closest.z = f_clamp(loc.z, -cd, cd);
        Vec3 diff = v_sub(loc, closest);
        float d2 = v_dot(diff, diff);
        if (d2 > 1e-10f) {
            float dist = f_sqrt(d2);
            nLoc = v_mul(diff, 1.0f / dist);
            signedDist = dist - dynR;
        } else {
            // 中心已落入盒体内部：按 6 个面中距离最近的面推出
            float dx = cw - f_abs(loc.x);
            float dy = ch - f_abs(loc.y);
            float dz = cd - f_abs(loc.z);
            if (dx <= dy && dx <= dz) {
                float sx = loc.x >= 0.0f ? 1.0f : -1.0f;
                nLoc = {sx, 0.0f, 0.0f};
                closest.x = sx * cw;
                signedDist = -(dx + dynR);
            } else if (dy <= dz) {
                float sy = loc.y >= 0.0f ? 1.0f : -1.0f;
                nLoc = {0.0f, sy, 0.0f};
                closest.y = sy * ch;
                signedDist = -(dy + dynR);
            } else {
                float sz = loc.z >= 0.0f ? 1.0f : -1.0f;
                nLoc = {0.0f, 0.0f, sz};
                closest.z = sz * cd;
                signedDist = -(dz + dynR);
            }
        }
    }
    outNW = q_rot(cQuat, nLoc);
    outRC = q_rot(cQuat, closest);
    return signedDist;
}

static int32_t g_numBodies = 0;
static int32_t g_numJoints = 0;
static int32_t g_numKin = 0;

extern "C" {

float* ptr_pos()            { return g_pos; }
float* ptr_quat()           { return g_quat; }
float* ptr_vel()            { return g_vel; }
float* ptr_ang()            { return g_ang; }
float* ptr_shape()          { return g_shape; }
float* ptr_invI()           { return g_invI; }
int32_t* ptr_meta()         { return g_meta; }
float* ptr_fric()           { return g_fric; }
float* ptr_anchorPrevPos()  { return g_anchorPrevPos; }
float* ptr_anchorCurrPos()  { return g_anchorCurrPos; }
float* ptr_anchorPrevQuat() { return g_anchorPrevQuat; }
float* ptr_anchorCurrQuat() { return g_anchorCurrQuat; }

int32_t* ptr_jIds()         { return g_jIds; }
float* ptr_jLocA()          { return g_jLocA; }
float* ptr_jLocB()          { return g_jLocB; }
float* ptr_jQA()            { return g_jQA; }
float* ptr_jQB()            { return g_jQB; }
float* ptr_jLinLo()         { return g_jLinLo; }
float* ptr_jLinHi()         { return g_jLinHi; }
float* ptr_jAngLo()         { return g_jAngLo; }
float* ptr_jAngHi()         { return g_jAngHi; }
float* ptr_jSprLin()        { return g_jSprLin; }
float* ptr_jSprAng()        { return g_jSprAng; }

int32_t init_world(int32_t numBodies, int32_t numJoints) {
    if (numBodies > MAX_BODIES || numJoints > MAX_JOINTS) return -1;
    g_numBodies = numBodies;
    g_numJoints = numJoints;
    g_numKin = 0;
    for (int32_t i = 0; i < numBodies; i++) {
        if (g_meta[i * 4 + 0] == 0 && g_numKin < MAX_COLLIDERS) {
            g_kinIdx[g_numKin++] = i;
        }
    }
    return g_numKin;
}

int32_t step_world(
    int32_t substeps,
    int32_t pgsIters,
    float h,
    float gravX, float gravY, float gravZ,
    float stopErp,
    int32_t windEnabled,
    float windDirX, float windDirY, float windDirZ,
    float windStrength, float windGust, float simTime
) {
    if (substeps <= 0 || h <= 0.0f) return 0;
    const float invH = 1.0f / h;
    const float erpRate = f_clamp(stopErp, 0.05f, 0.85f) * invH;
    int32_t lastContacts = 0;

    for (int32_t step = 0; step < substeps; step++) {
        const float alpha = float(step + 1) / float(substeps);
        const float tMid = simTime + (float(step) + 0.5f) * h;

        // 1. Anchors + gravity + damping + wind
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            const int32_t type = g_meta[i4 + 0];
            if (type == 0) {
                float px = g_anchorPrevPos[i4+0] + (g_anchorCurrPos[i4+0] - g_anchorPrevPos[i4+0]) * alpha;
                float py = g_anchorPrevPos[i4+1] + (g_anchorCurrPos[i4+1] - g_anchorPrevPos[i4+1]) * alpha;
                float pz = g_anchorPrevPos[i4+2] + (g_anchorCurrPos[i4+2] - g_anchorPrevPos[i4+2]) * alpha;
                g_vel[i4+0] = (px - g_pos[i4+0]) * invH;
                g_vel[i4+1] = (py - g_pos[i4+1]) * invH;
                g_vel[i4+2] = (pz - g_pos[i4+2]) * invH;
                g_pos[i4+0] = px; g_pos[i4+1] = py; g_pos[i4+2] = pz;
                Quat qOld = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
                Quat qn = q_nlerp(
                    {g_anchorPrevQuat[i4+0], g_anchorPrevQuat[i4+1], g_anchorPrevQuat[i4+2], g_anchorPrevQuat[i4+3]},
                    {g_anchorCurrQuat[i4+0], g_anchorCurrQuat[i4+1], g_anchorCurrQuat[i4+2], g_anchorCurrQuat[i4+3]},
                    alpha);
                g_quat[i4+0] = qn.x; g_quat[i4+1] = qn.y; g_quat[i4+2] = qn.z; g_quat[i4+3] = qn.w;
                // 计算 Kinematic 碰撞体的子步旋转角速度，用于接触点表面速度 v_c + w_c x r_c
                Quat dq = q_mul(qn, {-qOld.x, -qOld.y, -qOld.z, qOld.w});
                float wScale = (dq.w < 0.0f) ? (-2.0f * invH) : (2.0f * invH);
                g_ang[i4+0] = f_clamp(dq.x * wScale, -80.0f, 80.0f);
                g_ang[i4+1] = f_clamp(dq.y * wScale, -80.0f, 80.0f);
                g_ang[i4+2] = f_clamp(dq.z * wScale, -80.0f, 80.0f);
            } else {
                const float invM = g_pos[i4 + 3];
                if (type == 2) {
                    float px = g_anchorPrevPos[i4+0] + (g_anchorCurrPos[i4+0] - g_anchorPrevPos[i4+0]) * alpha;
                    float py = g_anchorPrevPos[i4+1] + (g_anchorCurrPos[i4+1] - g_anchorPrevPos[i4+1]) * alpha;
                    float pz = g_anchorPrevPos[i4+2] + (g_anchorCurrPos[i4+2] - g_anchorPrevPos[i4+2]) * alpha;
                    g_vel[i4+0] = (px - g_pos[i4+0]) * invH;
                    g_vel[i4+1] = (py - g_pos[i4+1]) * invH;
                    g_vel[i4+2] = (pz - g_pos[i4+2]) * invH;
                } else {
                    float ld = f_exp_neg(g_vel[i4+3] * h);
                    g_vel[i4+0] = (g_vel[i4+0] + gravX * h) * ld;
                    g_vel[i4+1] = (g_vel[i4+1] + gravY * h) * ld;
                    g_vel[i4+2] = (g_vel[i4+2] + gravZ * h) * ld;
                }
                float ad = f_exp_neg(g_ang[i4+3] * h);
                g_ang[i4+0] *= ad; g_ang[i4+1] *= ad; g_ang[i4+2] *= ad;

                if (windEnabled && type == 1 && invM > 0.0f && windStrength > 0.0f) {
                    float effStr = windStrength;
                    if (windGust > 0.0f) {
                        float phase = 0.19f * g_pos[i4+0] + 0.11f * g_pos[i4+1] + 0.23f * g_pos[i4+2];
                        float vari = 0.65f * f_sin(2.5132741f * tMid + phase)
                                   + 0.35f * f_sin(4.5867252f * tMid + 1.37f * phase);
                        effStr = f_max(0.0f, windStrength * (1.0f + (windGust * 0.01f) * vari));
                    }
                    if (effStr > 0.0f) {
                        float airSpd = f_sqrt(20.0f * effStr);
                        Vec3 rel = {windDirX * airSpd - g_vel[i4+0], windDirY * airSpd - g_vel[i4+1], windDirZ * airSpd - g_vel[i4+2]};
                        float spd = f_sqrt(v_dot(rel, rel));
                        if (spd > 1e-6f) {
                            Quat q = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
                            Vec3 ln = q_rot_inv(q, v_mul(rel, 1.0f / spd));
                            float sx = g_shape[i4+0], sy = g_shape[i4+1], sz = g_shape[i4+2];
                            int32_t st = g_meta[i4+1];
                            float area = (st == 0) ? (3.1415926f * sx * sx)
                                       : (st == 1) ? (4.0f * (sy * sz * f_abs(ln.x) + sx * sz * f_abs(ln.y) + sx * sy * f_abs(ln.z)))
                                                   : (3.1415926f * sx * sx + 2.0f * sx * sy * f_sqrt(f_max(0.0f, 1.0f - ln.y * ln.y)));
                            float drag = 0.5f * area * spd;
                            float k = (drag / (1.0f + h * invM * drag)) * invM * h;
                            g_vel[i4+0] += rel.x * k; g_vel[i4+1] += rel.y * k; g_vel[i4+2] += rel.z * k;
                        }
                    }
                }
            }
        }

        // 2. SIMD AABB Broadphase + Speculative Narrowphase
        for (int32_t k = 0; k < g_numKin; k++) {
            int32_t ki = g_kinIdx[k] * 4;
            float r = g_shape[ki + 3];
            g_kinMinX[k] = g_pos[ki+0] - r; g_kinMaxX[k] = g_pos[ki+0] + r;
            g_kinMinY[k] = g_pos[ki+1] - r; g_kinMaxY[k] = g_pos[ki+1] + r;
            g_kinMinZ[k] = g_pos[ki+2] - r; g_kinMaxZ[k] = g_pos[ki+2] + r;
        }
        int32_t kinPad = (g_numKin + 3) & ~3;
        for (int32_t k = g_numKin; k < kinPad; k++) {
            g_kinMinX[k] = 1e9f; g_kinMaxX[k] = -1e9f;
            g_kinMinY[k] = 1e9f; g_kinMaxY[k] = -1e9f;
            g_kinMinZ[k] = 1e9f; g_kinMaxZ[k] = -1e9f;
        }

        int32_t numContacts = 0;
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            if (g_meta[i4 + 0] != 1) continue;
            const float px = g_pos[i4+0], py = g_pos[i4+1], pz = g_pos[i4+2];
            const float dr = g_shape[i4+3];
            const int32_t dGrp = g_meta[i4+2], dMask = g_meta[i4+3];
            // 预测性接触前瞻边距：结合当前速度估计与基础安全边距，避免高速单步冲穿表面
            const float spdEst = f_abs(g_vel[i4+0]) + f_abs(g_vel[i4+1]) + f_abs(g_vel[i4+2]);
            const float specMargin = f_clamp(spdEst * h + 0.08f, 0.08f, 0.6f);
            const float queryR = dr + specMargin;

            const float bMinXf = px - queryR, bMaxXf = px + queryR;
            const float bMinYf = py - queryR, bMaxYf = py + queryR;
            const float bMinZf = pz - queryR, bMaxZf = pz + queryR;
#ifdef __wasm_simd128__
            v128_t bMinX = wasm_f32x4_splat(bMinXf), bMaxX = wasm_f32x4_splat(bMaxXf);
            v128_t bMinY = wasm_f32x4_splat(bMinYf), bMaxY = wasm_f32x4_splat(bMaxYf);
            v128_t bMinZ = wasm_f32x4_splat(bMinZf), bMaxZ = wasm_f32x4_splat(bMaxZf);

            for (int32_t k = 0; k < kinPad; k += 4) {
                v128_t ox = wasm_v128_and(wasm_f32x4_le(bMinX, wasm_v128_load(&g_kinMaxX[k])),
                                          wasm_f32x4_ge(bMaxX, wasm_v128_load(&g_kinMinX[k])));
                v128_t oy = wasm_v128_and(wasm_f32x4_le(bMinY, wasm_v128_load(&g_kinMaxY[k])),
                                          wasm_f32x4_ge(bMaxY, wasm_v128_load(&g_kinMinY[k])));
                v128_t oz = wasm_v128_and(wasm_f32x4_le(bMinZ, wasm_v128_load(&g_kinMaxZ[k])),
                                          wasm_f32x4_ge(bMaxZ, wasm_v128_load(&g_kinMinZ[k])));
                int32_t hitMask = wasm_i32x4_bitmask(wasm_v128_and(wasm_v128_and(ox, oy), oz));
                if (!hitMask) continue;
#else
            for (int32_t k = 0; k < kinPad; k += 4) {
                int32_t hitMask = 0;
                for (int lane = 0; lane < 4; lane++) {
                    int32_t idx = k + lane;
                    if (bMinXf <= g_kinMaxX[idx] && bMaxXf >= g_kinMinX[idx] &&
                        bMinYf <= g_kinMaxY[idx] && bMaxYf >= g_kinMinY[idx] &&
                        bMinZf <= g_kinMaxZ[idx] && bMaxZf >= g_kinMinZ[idx]) hitMask |= (1 << lane);
                }
                if (!hitMask) continue;
#endif

                for (int lane = 0; lane < 4; lane++) {
                    if (!(hitMask & (1 << lane))) continue;
                    int32_t col = g_kinIdx[k + lane];
                    int32_t c4 = col * 4;
                    if (!((dMask & g_meta[c4+2]) && (g_meta[c4+3] & dGrp))) continue;

                    float dynR = (g_meta[i4+1] == 1) ? f_min(g_shape[i4+0], f_min(g_shape[i4+1], g_shape[i4+2])) : g_shape[i4+0];
                    if (dynR < 0.005f) dynR = 0.02f;

                    Vec3 nW, rC;
                    float signedDist = compute_kin_sdf({px, py, pz}, dynR, c4, nW, rC);
                    if (signedDist < specMargin && numContacts < MAX_CONTACTS) {
                        // 碰撞体表面接触点速度 = 质心线速度 + 角速度 x 接触臂
                        Vec3 wC = {g_ang[c4+0], g_ang[c4+1], g_ang[c4+2]};
                        Vec3 wCr = v_cross(wC, rC);
                        float svx = g_vel[c4+0] + wCr.x;
                        float svy = g_vel[c4+1] + wCr.y;
                        float svz = g_vel[c4+2] + wCr.z;
                        float bias = (signedDist < 0.0f)
                            ? (0.45f * invH * f_max(0.0f, f_min(-signedDist, 2.0f) - 0.002f))
                            : (-signedDist * invH);
                        g_contacts[numContacts++] = {
                            i4, c4, nW.x, nW.y, nW.z,
                            svx, svy, svz,
                            bias, g_pos[i4 + 3], f_sqrt(g_fric[i] * g_fric[col]), 0.0f
                        };
                    }
                }
            }
        }
        lastContacts = numContacts;

        // 3. Build EXACT Bullet 6-DoF constraint rows (precomputing world axes & exact effective mass!)
        int32_t numRows = 0;
        const Vec3 basis[3] = {{1,0,0}, {0,1,0}, {0,0,1}};
        for (int32_t j = 0; j < g_numJoints; j++) {
            const int32_t a4 = g_jIds[j * 2 + 0] * 4;
            const int32_t b4 = g_jIds[j * 2 + 1] * 4;
            const int32_t tA = g_meta[a4 + 0], tB = g_meta[b4 + 0];
            if (tA == 0 && tB == 0) continue;

            const int32_t j4 = j * 4;
            const float mA = (tA == 1) ? g_pos[a4 + 3] : 0.0f;
            const float mB = (tB == 1) ? g_pos[b4 + 3] : 0.0f;
            Quat qA = {g_quat[a4+0], g_quat[a4+1], g_quat[a4+2], g_quat[a4+3]};
            Quat qB = {g_quat[b4+0], g_quat[b4+1], g_quat[b4+2], g_quat[b4+3]};
            Vec3 rA = q_rot(qA, {g_jLocA[j4+0], g_jLocA[j4+1], g_jLocA[j4+2]});
            Vec3 rB = q_rot(qB, {g_jLocB[j4+0], g_jLocB[j4+1], g_jLocB[j4+2]});
            Quat jFrameA = q_mul(qA, {g_jQA[j4+0], g_jQA[j4+1], g_jQA[j4+2], g_jQA[j4+3]});
            Quat jFrameB = q_mul(qB, {g_jQB[j4+0], g_jQB[j4+1], g_jQB[j4+2], g_jQB[j4+3]});

            Vec3 axes[3] = {q_rot(jFrameA, basis[0]), q_rot(jFrameA, basis[1]), q_rot(jFrameA, basis[2])};
            Vec3 posDiff = {
                (g_pos[b4+0] + rB.x) - (g_pos[a4+0] + rA.x),
                (g_pos[b4+1] + rB.y) - (g_pos[a4+1] + rA.y),
                (g_pos[b4+2] + rB.z) - (g_pos[a4+2] + rA.z)
            };

            // 3 Linear rows
            if (mA + mB > 0.0f) {
                for (int ax = 0; ax < 3; ax++) {
                    float lo = g_jLinLo[j4+ax], hi = g_jLinHi[j4+ax];
                    float e = v_dot(posDiff, axes[ax]);
                    float rhs = 0.0f, lLo = -1e4f, lHi = 1e4f, cfm = 1e-6f;
                    bool active = false;
                    if (lo >= hi - 1e-6f) {
                        rhs = -erpRate * (e - lo); active = true;
                    } else if (e < lo) {
                        rhs = -erpRate * (e - lo); lLo = 0.0f; active = true;
                    } else if (e > hi) {
                        rhs = -erpRate * (e - hi); lHi = 0.0f; active = true;
                    } else if (g_jSprLin[j4+ax] > 0.0f) {
                        // Bullet-style spring row: stiffness k with clean implicit stabilization
                        float k = g_jSprLin[j4+ax];
                        rhs = -(k * h) * e;
                        cfm = 1.0f / (k * h + 1.0f) * 1e-2f;
                        active = true;
                    }
                    if (!active || numRows >= MAX_ROWS) continue;
                    Vec3 n = axes[ax];
                    Vec3 rAxn = v_cross(rA, n);
                    Vec3 rBxn = v_cross(rB, n);
                    Vec3 iA = (tA != 0) ? invI_world_mul(qA, &g_invI[a4], rAxn) : Vec3{0,0,0};
                    Vec3 iB = (tB != 0) ? invI_world_mul(qB, &g_invI[b4], rBxn) : Vec3{0,0,0};
                    float eff = mA + mB + v_dot(rAxn, iA) + v_dot(rBxn, iB) + cfm;
                    g_rows[numRows++] = {
                        a4, b4, n.x, n.y, n.z,
                        rAxn.x, rAxn.y, rAxn.z, rBxn.x, rBxn.y, rBxn.z,
                        iA.x, iA.y, iA.z, iB.x, iB.y, iB.z,
                        mA, mB, 1.0f / eff, rhs, lLo, lHi, 0.0f, 0
                    };
                }
            }

            // 3 Angular rows
            Quat qRel = q_mul({-jFrameA.x, -jFrameA.y, -jFrameA.z, jFrameA.w}, jFrameB);
            float sg = qRel.w < 0.0f ? -2.0f : 2.0f;
            float angArr[3] = {qRel.x * sg, qRel.y * sg, qRel.z * sg};
            for (int ax = 0; ax < 3; ax++) {
                float lo = g_jAngLo[j4+ax], hi = g_jAngHi[j4+ax];
                float e = angArr[ax];
                float rhs = 0.0f, lLo = -1e3f, lHi = 1e3f, cfm = 1e-6f;
                bool active = false;
                if (lo >= hi - 1e-6f) {
                    rhs = -erpRate * (e - lo); active = true;
                } else if (e < lo) {
                    rhs = -erpRate * (e - lo); lLo = 0.0f; active = true;
                } else if (e > hi) {
                    rhs = -erpRate * (e - hi); lHi = 0.0f; active = true;
                } else if (g_jSprAng[j4+ax] > 0.0f) {
                    float k = g_jSprAng[j4+ax];
                    rhs = -(k * h) * e;
                    cfm = 1.0f / (k * h + 1.0f) * 1e-2f;
                    active = true;
                }
                if (!active || numRows >= MAX_ROWS) continue;
                Vec3 n = axes[ax];
                Vec3 iA = (tA != 0) ? invI_world_mul(qA, &g_invI[a4], n) : Vec3{0,0,0};
                Vec3 iB = (tB != 0) ? invI_world_mul(qB, &g_invI[b4], n) : Vec3{0,0,0};
                float eff = v_dot(n, iA) + v_dot(n, iB) + cfm;
                if (eff <= 1e-7f) continue;
                g_rows[numRows++] = {
                    a4, b4, n.x, n.y, n.z,
                    n.x, n.y, n.z, n.x, n.y, n.z,
                    iA.x, iA.y, iA.z, iB.x, iB.y, iB.z,
                    0.0f, 0.0f, 1.0f / eff, rhs, lLo, lHi, 0.0f, 1
                };
            }
        }

        // 4. Ultra-tight Bullet Sequential Impulse PGS inner loop (pure dot products, ZERO quaternions!)
        for (int32_t iter = 0; iter < pgsIters; iter++) {
            for (int32_t r = 0; r < numRows; r++) {
                SolverRow& row = g_rows[r];
                const int32_t a4 = row.a4, b4 = row.b4;
                float jv;
                if (row.isAng) {
                    jv = (g_ang[b4+0] - g_ang[a4+0]) * row.nx
                       + (g_ang[b4+1] - g_ang[a4+1]) * row.ny
                       + (g_ang[b4+2] - g_ang[a4+2]) * row.nz;
                } else {
                    jv = (g_vel[b4+0] - g_vel[a4+0]) * row.nx
                       + (g_vel[b4+1] - g_vel[a4+1]) * row.ny
                       + (g_vel[b4+2] - g_vel[a4+2]) * row.nz
                       + g_ang[b4+0] * row.rBxnx + g_ang[b4+1] * row.rBxny + g_ang[b4+2] * row.rBxnz
                       - g_ang[a4+0] * row.rAxnx - g_ang[a4+1] * row.rAxny - g_ang[a4+2] * row.rAxnz;
                }
                float dLam = (row.rhs - jv) * row.invEff;
                float newLam = f_clamp(row.lam + dLam, row.lo, row.hi);
                dLam = newLam - row.lam;
                row.lam = newLam;
                if (row.mA > 0.0f) {
                    float dA = dLam * row.mA;
                    g_vel[a4+0] -= row.nx * dA; g_vel[a4+1] -= row.ny * dA; g_vel[a4+2] -= row.nz * dA;
                }
                if (row.mB > 0.0f) {
                    float dB = dLam * row.mB;
                    g_vel[b4+0] += row.nx * dB; g_vel[b4+1] += row.ny * dB; g_vel[b4+2] += row.nz * dB;
                }
                g_ang[a4+0] -= row.iAx * dLam; g_ang[a4+1] -= row.iAy * dLam; g_ang[a4+2] -= row.iAz * dLam;
                g_ang[b4+0] += row.iBx * dLam; g_ang[b4+1] += row.iBy * dLam; g_ang[b4+2] += row.iBz * dLam;
            }

            for (int32_t c = 0; c < numContacts; c++) {
                Contact& ct = g_contacts[c];
                const int32_t d4 = ct.d4;
                const float invM = ct.invM;
                float rvx = g_vel[d4+0] - ct.vx, rvy = g_vel[d4+1] - ct.vy, rvz = g_vel[d4+2] - ct.vz;
                float vn = rvx * ct.nx + rvy * ct.ny + rvz * ct.nz;
                float newLam = f_max(0.0f, ct.lamN + (ct.bias - vn) / invM);
                float dLam = newLam - ct.lamN;
                ct.lamN = newLam;
                float imp = dLam * invM;
                g_vel[d4+0] += ct.nx * imp; g_vel[d4+1] += ct.ny * imp; g_vel[d4+2] += ct.nz * imp;

                if (ct.fric > 0.0f && newLam > 0.0f) {
                    rvx = g_vel[d4+0] - ct.vx; rvy = g_vel[d4+1] - ct.vy; rvz = g_vel[d4+2] - ct.vz;
                    float vn2 = rvx * ct.nx + rvy * ct.ny + rvz * ct.nz;
                    float vtx = rvx - ct.nx * vn2, vty = rvy - ct.ny * vn2, vtz = rvz - ct.nz * vn2;
                    float vtL = f_sqrt(vtx*vtx + vty*vty + vtz*vtz);
                    if (vtL > 1e-5f) {
                        float jt = f_min(vtL / invM, ct.fric * newLam) * invM / vtL;
                        g_vel[d4+0] -= vtx * jt; g_vel[d4+1] -= vty * jt; g_vel[d4+2] -= vtz * jt;
                    }
                }
            }
        }

        // 5. Integrate transforms (放宽快速旋转速度上限，防止外围裙摆掉队穿模)
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            const int32_t type = g_meta[i4 + 0];
            if (type == 0) continue;
            float vx = f_clamp(g_vel[i4+0], -150.0f, 150.0f);
            float vy = f_clamp(g_vel[i4+1], -150.0f, 150.0f);
            float vz = f_clamp(g_vel[i4+2], -150.0f, 150.0f);
            g_vel[i4+0] = vx; g_vel[i4+1] = vy; g_vel[i4+2] = vz;
            float wx = f_clamp(g_ang[i4+0], -80.0f, 80.0f);
            float wy = f_clamp(g_ang[i4+1], -80.0f, 80.0f);
            float wz = f_clamp(g_ang[i4+2], -80.0f, 80.0f);
            g_ang[i4+0] = wx; g_ang[i4+1] = wy; g_ang[i4+2] = wz;

            if (type == 1) {
                g_pos[i4+0] += vx * h;
                g_pos[i4+1] += vy * h;
                g_pos[i4+2] += vz * h;
            } else {
                g_pos[i4+0] = g_anchorPrevPos[i4+0] + (g_anchorCurrPos[i4+0] - g_anchorPrevPos[i4+0]) * alpha;
                g_pos[i4+1] = g_anchorPrevPos[i4+1] + (g_anchorCurrPos[i4+1] - g_anchorPrevPos[i4+1]) * alpha;
                g_pos[i4+2] = g_anchorPrevPos[i4+2] + (g_anchorCurrPos[i4+2] - g_anchorPrevPos[i4+2]) * alpha;
            }
            Quat q = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
            Quat p = q_mul({0.5f * wx * h, 0.5f * wy * h, 0.5f * wz * h, 0.0f}, q);
            Quat qn = q_norm({q.x + p.x, q.y + p.y, q.z + p.z, q.w + p.w});
            g_quat[i4+0] = qn.x; g_quat[i4+1] = qn.y; g_quat[i4+2] = qn.z; g_quat[i4+3] = qn.w;
        }

        // 6. Post-Step Kinematic Depenetration（积分后硬位置推出，阻断深度穿透与法线翻转）
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            if (g_meta[i4 + 0] != 1) continue;
            float px = g_pos[i4+0], py = g_pos[i4+1], pz = g_pos[i4+2];
            const float dr = g_shape[i4+3];
            const int32_t dGrp = g_meta[i4+2], dMask = g_meta[i4+3];
            const float bMinXf = px - dr, bMaxXf = px + dr;
            const float bMinYf = py - dr, bMaxYf = py + dr;
            const float bMinZf = pz - dr, bMaxZf = pz + dr;
#ifdef __wasm_simd128__
            v128_t bMinX = wasm_f32x4_splat(bMinXf), bMaxX = wasm_f32x4_splat(bMaxXf);
            v128_t bMinY = wasm_f32x4_splat(bMinYf), bMaxY = wasm_f32x4_splat(bMaxYf);
            v128_t bMinZ = wasm_f32x4_splat(bMinZf), bMaxZ = wasm_f32x4_splat(bMaxZf);
            for (int32_t k = 0; k < kinPad; k += 4) {
                v128_t ox = wasm_v128_and(wasm_f32x4_le(bMinX, wasm_v128_load(&g_kinMaxX[k])),
                                          wasm_f32x4_ge(bMaxX, wasm_v128_load(&g_kinMinX[k])));
                v128_t oy = wasm_v128_and(wasm_f32x4_le(bMinY, wasm_v128_load(&g_kinMaxY[k])),
                                          wasm_f32x4_ge(bMaxY, wasm_v128_load(&g_kinMinY[k])));
                v128_t oz = wasm_v128_and(wasm_f32x4_le(bMinZ, wasm_v128_load(&g_kinMaxZ[k])),
                                          wasm_f32x4_ge(bMaxZ, wasm_v128_load(&g_kinMinZ[k])));
                int32_t hitMask = wasm_i32x4_bitmask(wasm_v128_and(wasm_v128_and(ox, oy), oz));
                if (!hitMask) continue;
#else
            for (int32_t k = 0; k < kinPad; k += 4) {
                int32_t hitMask = 0;
                for (int lane = 0; lane < 4; lane++) {
                    int32_t idx = k + lane;
                    if (bMinXf <= g_kinMaxX[idx] && bMaxXf >= g_kinMinX[idx] &&
                        bMinYf <= g_kinMaxY[idx] && bMaxYf >= g_kinMinY[idx] &&
                        bMinZf <= g_kinMaxZ[idx] && bMaxZf >= g_kinMinZ[idx]) hitMask |= (1 << lane);
                }
                if (!hitMask) continue;
#endif
                for (int lane = 0; lane < 4; lane++) {
                    if (!(hitMask & (1 << lane))) continue;
                    int32_t col = g_kinIdx[k + lane];
                    int32_t c4 = col * 4;
                    if (!((dMask & g_meta[c4+2]) && (g_meta[c4+3] & dGrp))) continue;

                    float dynR = (g_meta[i4+1] == 1) ? f_min(g_shape[i4+0], f_min(g_shape[i4+1], g_shape[i4+2])) : g_shape[i4+0];
                    if (dynR < 0.005f) dynR = 0.02f;

                    Vec3 nW, rC;
                    float signedDist = compute_kin_sdf({px, py, pz}, dynR, c4, nW, rC);
                    if (signedDist < -0.001f) {
                        float push = f_min(-signedDist, 1.5f) * 0.9f;
                        px += nW.x * push; py += nW.y * push; pz += nW.z * push;
                        g_pos[i4+0] = px; g_pos[i4+1] = py; g_pos[i4+2] = pz;
                        // 消除残留的朝向碰撞体内部的法向相对速度
                        Vec3 wC = {g_ang[c4+0], g_ang[c4+1], g_ang[c4+2]};
                        Vec3 wCr = v_cross(wC, rC);
                        float rvx = g_vel[i4+0] - (g_vel[c4+0] + wCr.x);
                        float rvy = g_vel[i4+1] - (g_vel[c4+1] + wCr.y);
                        float rvz = g_vel[i4+2] - (g_vel[c4+2] + wCr.z);
                        float vn = rvx * nW.x + rvy * nW.y + rvz * nW.z;
                        if (vn < 0.0f) {
                            g_vel[i4+0] -= nW.x * vn;
                            g_vel[i4+1] -= nW.y * vn;
                            g_vel[i4+2] -= nW.z * vn;
                        }
                    }
                }
            }
        }
    }
    return lastContacts;
}

#ifndef PGS_ONLY
// ============================================================================
// Anti-Jitter WASM SIMD XPBD Solver (Müller et al. 2020 + Resting Stabilization)
// Fixes ribbon/ahoge/skirt jitter via:
//   1. Exact world-space inverse inertia tensor R * invI * R^T in positional/angular generalized mass
//   2. Contact slop + gentle relaxation (0.65) + joint->contact->joint-lock ordering (no limit/contact buzz)
//   3. Substep micro-velocity damping & zero-bounce resting contact velocity projection + Coulomb friction
// ============================================================================
alignas(16) static float g_prevPos[MAX_BODIES * 4];
alignas(16) static float g_prevQuat[MAX_BODIES * 4];

static inline void apply_xpbd_pos_corr(int32_t a4, int32_t b4, int32_t tA, int32_t tB,
                                       Vec3 rA, Vec3 rB, Vec3 n, float c, float alphaC) {
    float mA = (tA == 1) ? g_pos[a4 + 3] : 0.0f;
    float mB = (tB == 1) ? g_pos[b4 + 3] : 0.0f;
    Quat qA = {g_quat[a4+0], g_quat[a4+1], g_quat[a4+2], g_quat[a4+3]};
    Quat qB = {g_quat[b4+0], g_quat[b4+1], g_quat[b4+2], g_quat[b4+3]};
    Vec3 rAxn = v_cross(rA, n);
    Vec3 rBxn = v_cross(rB, n);
    Vec3 iA = (tA != 0) ? invI_world_mul(qA, &g_invI[a4], rAxn) : Vec3{0,0,0};
    Vec3 iB = (tB != 0) ? invI_world_mul(qB, &g_invI[b4], rBxn) : Vec3{0,0,0};
    float wSum = mA + mB + v_dot(rAxn, iA) + v_dot(rBxn, iB);
    if (wSum <= 1e-8f) return;
    float dLam = -c / (wSum + alphaC);
    if (mA > 0.0f) {
        float sA = dLam * mA;
        g_pos[a4+0] -= n.x * sA; g_pos[a4+1] -= n.y * sA; g_pos[a4+2] -= n.z * sA;
    }
    if (mB > 0.0f) {
        float sB = dLam * mB;
        g_pos[b4+0] += n.x * sB; g_pos[b4+1] += n.y * sB; g_pos[b4+2] += n.z * sB;
    }
    if (tA != 0) {
        Quat dq = q_mul({-0.5f * iA.x * dLam, -0.5f * iA.y * dLam, -0.5f * iA.z * dLam, 0.0f}, qA);
        Quat qn = q_norm({qA.x + dq.x, qA.y + dq.y, qA.z + dq.z, qA.w + dq.w});
        g_quat[a4+0] = qn.x; g_quat[a4+1] = qn.y; g_quat[a4+2] = qn.z; g_quat[a4+3] = qn.w;
    }
    if (tB != 0) {
        Quat dq = q_mul({0.5f * iB.x * dLam, 0.5f * iB.y * dLam, 0.5f * iB.z * dLam, 0.0f}, qB);
        Quat qn = q_norm({qB.x + dq.x, qB.y + dq.y, qB.z + dq.z, qB.w + dq.w});
        g_quat[b4+0] = qn.x; g_quat[b4+1] = qn.y; g_quat[b4+2] = qn.z; g_quat[b4+3] = qn.w;
    }
}

static inline void apply_xpbd_ang_corr(int32_t a4, int32_t b4, int32_t tA, int32_t tB,
                                       Vec3 axis, float err, float alphaC) {
    Quat qA = {g_quat[a4+0], g_quat[a4+1], g_quat[a4+2], g_quat[a4+3]};
    Quat qB = {g_quat[b4+0], g_quat[b4+1], g_quat[b4+2], g_quat[b4+3]};
    Vec3 iA = (tA != 0) ? invI_world_mul(qA, &g_invI[a4], axis) : Vec3{0,0,0};
    Vec3 iB = (tB != 0) ? invI_world_mul(qB, &g_invI[b4], axis) : Vec3{0,0,0};
    float wSum = v_dot(axis, iA) + v_dot(axis, iB);
    if (wSum <= 1e-8f) return;
    float dLam = -err / (wSum + alphaC);
    if (tA != 0) {
        Quat dq = q_mul({-0.5f * iA.x * dLam, -0.5f * iA.y * dLam, -0.5f * iA.z * dLam, 0.0f}, qA);
        Quat qn = q_norm({qA.x + dq.x, qA.y + dq.y, qA.z + dq.z, qA.w + dq.w});
        g_quat[a4+0] = qn.x; g_quat[a4+1] = qn.y; g_quat[a4+2] = qn.z; g_quat[a4+3] = qn.w;
    }
    if (tB != 0) {
        Quat dq = q_mul({0.5f * iB.x * dLam, 0.5f * iB.y * dLam, 0.5f * iB.z * dLam, 0.0f}, qB);
        Quat qn = q_norm({qB.x + dq.x, qB.y + dq.y, qB.z + dq.z, qB.w + dq.w});
        g_quat[b4+0] = qn.x; g_quat[b4+1] = qn.y; g_quat[b4+2] = qn.z; g_quat[b4+3] = qn.w;
    }
}

int32_t step_world_xpbd(
    int32_t substeps,
    float frameDt,
    float gravX, float gravY, float gravZ,
    int32_t windEnabled,
    float windDirX, float windDirY, float windDirZ,
    float windStrength, float windGust, float simTime
) {
    if (substeps <= 0 || frameDt <= 0.0f) return 0;
    const float h = frameDt / float(substeps);
    const float invH = 1.0f / h;
    const float invH2 = invH * invH;
    const Vec3 basis[3] = {{1,0,0}, {0,1,0}, {0,0,1}};
    int32_t lastContacts = 0;

    for (int32_t step = 0; step < substeps; step++) {
        const float alpha = float(step + 1) / float(substeps);
        const float tMid = simTime + (float(step) + 0.5f) * h;

        // 1. Save prevPos/prevQuat + Predict pose (with exact Bullet damping & wind)
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            g_prevPos[i4+0] = g_pos[i4+0]; g_prevPos[i4+1] = g_pos[i4+1]; g_prevPos[i4+2] = g_pos[i4+2];
            g_prevQuat[i4+0] = g_quat[i4+0]; g_prevQuat[i4+1] = g_quat[i4+1]; g_prevQuat[i4+2] = g_quat[i4+2]; g_prevQuat[i4+3] = g_quat[i4+3];

            const int32_t type = g_meta[i4 + 0];
            if (type == 0) {
                float px = g_anchorPrevPos[i4+0] + (g_anchorCurrPos[i4+0] - g_anchorPrevPos[i4+0]) * alpha;
                float py = g_anchorPrevPos[i4+1] + (g_anchorCurrPos[i4+1] - g_anchorPrevPos[i4+1]) * alpha;
                float pz = g_anchorPrevPos[i4+2] + (g_anchorCurrPos[i4+2] - g_anchorPrevPos[i4+2]) * alpha;
                g_vel[i4+0] = (px - g_pos[i4+0]) * invH;
                g_vel[i4+1] = (py - g_pos[i4+1]) * invH;
                g_vel[i4+2] = (pz - g_pos[i4+2]) * invH;
                g_pos[i4+0] = px; g_pos[i4+1] = py; g_pos[i4+2] = pz;
                Quat qOld = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
                Quat qn = q_nlerp(
                    {g_anchorPrevQuat[i4+0], g_anchorPrevQuat[i4+1], g_anchorPrevQuat[i4+2], g_anchorPrevQuat[i4+3]},
                    {g_anchorCurrQuat[i4+0], g_anchorCurrQuat[i4+1], g_anchorCurrQuat[i4+2], g_anchorCurrQuat[i4+3]},
                    alpha);
                g_quat[i4+0] = qn.x; g_quat[i4+1] = qn.y; g_quat[i4+2] = qn.z; g_quat[i4+3] = qn.w;
                // 计算 Kinematic 碰撞体的子步旋转角速度，用于接触点表面速度 v_c + w_c x r_c
                Quat dq = q_mul(qn, {-qOld.x, -qOld.y, -qOld.z, qOld.w});
                float wScale = (dq.w < 0.0f) ? (-2.0f * invH) : (2.0f * invH);
                g_ang[i4+0] = f_clamp(dq.x * wScale, -80.0f, 80.0f);
                g_ang[i4+1] = f_clamp(dq.y * wScale, -80.0f, 80.0f);
                g_ang[i4+2] = f_clamp(dq.z * wScale, -80.0f, 80.0f);
            } else {
                const float invM = g_pos[i4 + 3];
                if (type == 2) {
                    g_pos[i4+0] = g_anchorPrevPos[i4+0] + (g_anchorCurrPos[i4+0] - g_anchorPrevPos[i4+0]) * alpha;
                    g_pos[i4+1] = g_anchorPrevPos[i4+1] + (g_anchorCurrPos[i4+1] - g_anchorPrevPos[i4+1]) * alpha;
                    g_pos[i4+2] = g_anchorPrevPos[i4+2] + (g_anchorCurrPos[i4+2] - g_anchorPrevPos[i4+2]) * alpha;
                } else {
                    float ld = f_exp_neg(g_vel[i4+3] * h);
                    g_vel[i4+0] = (g_vel[i4+0] + gravX * h) * ld;
                    g_vel[i4+1] = (g_vel[i4+1] + gravY * h) * ld;
                    g_vel[i4+2] = (g_vel[i4+2] + gravZ * h) * ld;
                    if (windEnabled && invM > 0.0f && windStrength > 0.0f) {
                        float effStr = windStrength;
                        if (windGust > 0.0f) {
                            float phase = 0.19f * g_pos[i4+0] + 0.11f * g_pos[i4+1] + 0.23f * g_pos[i4+2];
                            float vari = 0.65f * f_sin(2.5132741f * tMid + phase)
                                       + 0.35f * f_sin(4.5867252f * tMid + 1.37f * phase);
                            effStr = f_max(0.0f, windStrength * (1.0f + (windGust * 0.01f) * vari));
                        }
                        if (effStr > 0.0f) {
                            float airSpd = f_sqrt(20.0f * effStr);
                            Vec3 rel = {windDirX * airSpd - g_vel[i4+0], windDirY * airSpd - g_vel[i4+1], windDirZ * airSpd - g_vel[i4+2]};
                            float spd = f_sqrt(v_dot(rel, rel));
                            if (spd > 1e-6f) {
                                Quat q = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
                                Vec3 ln = q_rot_inv(q, v_mul(rel, 1.0f / spd));
                                float sx = g_shape[i4+0], sy = g_shape[i4+1], sz = g_shape[i4+2];
                                int32_t st = g_meta[i4+1];
                                float area = (st == 0) ? (3.1415926f * sx * sx)
                                           : (st == 1) ? (4.0f * (sy * sz * f_abs(ln.x) + sx * sz * f_abs(ln.y) + sx * sy * f_abs(ln.z)))
                                                       : (3.1415926f * sx * sx + 2.0f * sx * sy * f_sqrt(f_max(0.0f, 1.0f - ln.y * ln.y)));
                                float drag = 0.5f * area * spd;
                                float k = (drag / (1.0f + h * invM * drag)) * invM * h;
                                g_vel[i4+0] += rel.x * k; g_vel[i4+1] += rel.y * k; g_vel[i4+2] += rel.z * k;
                            }
                        }
                    }
                    g_pos[i4+0] += g_vel[i4+0] * h;
                    g_pos[i4+1] += g_vel[i4+1] * h;
                    g_pos[i4+2] += g_vel[i4+2] * h;
                }
                float ad = f_exp_neg(g_ang[i4+3] * h);
                g_ang[i4+0] *= ad; g_ang[i4+1] *= ad; g_ang[i4+2] *= ad;
                Quat q = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
                Quat p = q_mul({0.5f * g_ang[i4+0] * h, 0.5f * g_ang[i4+1] * h, 0.5f * g_ang[i4+2] * h, 0.0f}, q);
                Quat qn = q_norm({q.x + p.x, q.y + p.y, q.z + p.z, q.w + p.w});
                g_quat[i4+0] = qn.x; g_quat[i4+1] = qn.y; g_quat[i4+2] = qn.z; g_quat[i4+3] = qn.w;
            }
        }

        // 2. Fast Vectorized XPBD 6-DoF Joint Constraints (1 linear + 1 angular projection per joint!)
        for (int32_t j = 0; j < g_numJoints; j++) {
            const int32_t a4 = g_jIds[j * 2 + 0] * 4;
            const int32_t b4 = g_jIds[j * 2 + 1] * 4;
            const int32_t tA = g_meta[a4 + 0], tB = g_meta[b4 + 0];
            if (tA == 0 && tB == 0) continue;
            const int32_t j4 = j * 4;

            // 2a. Single 3D Linear Limit/Spring Projection
            if (tA == 1 || tB == 1) {
                Quat qA = {g_quat[a4+0], g_quat[a4+1], g_quat[a4+2], g_quat[a4+3]};
                Quat qB = {g_quat[b4+0], g_quat[b4+1], g_quat[b4+2], g_quat[b4+3]};
                Vec3 rA = q_rot(qA, {g_jLocA[j4+0], g_jLocA[j4+1], g_jLocA[j4+2]});
                Vec3 rB = q_rot(qB, {g_jLocB[j4+0], g_jLocB[j4+1], g_jLocB[j4+2]});
                Quat jFrameA = q_mul(qA, {g_jQA[j4+0], g_jQA[j4+1], g_jQA[j4+2], g_jQA[j4+3]});
                Vec3 errLoc = q_rot_inv(jFrameA, {
                    (g_pos[b4+0] + rB.x) - (g_pos[a4+0] + rA.x),
                    (g_pos[b4+1] + rB.y) - (g_pos[a4+1] + rA.y),
                    (g_pos[b4+2] + rB.z) - (g_pos[a4+2] + rA.z)
                });
                float eArr[3] = {errLoc.x, errLoc.y, errLoc.z};
                float cArr[3] = {0.0f, 0.0f, 0.0f};
                float sprMax = 0.0f;
                bool hasHard = false;
                for (int ax = 0; ax < 3; ax++) {
                    float lo = g_jLinLo[j4+ax], hi = g_jLinHi[j4+ax], e = eArr[ax];
                    if (lo >= hi - 1e-6f) { cArr[ax] = e - lo; hasHard = true; }
                    else if (e < lo) { cArr[ax] = e - lo; hasHard = true; }
                    else if (e > hi) { cArr[ax] = e - hi; hasHard = true; }
                    else if (g_jSprLin[j4+ax] > 0.0f) { cArr[ax] = e; sprMax = f_max(sprMax, g_jSprLin[j4+ax]); }
                }
                float cLen2 = cArr[0]*cArr[0] + cArr[1]*cArr[1] + cArr[2]*cArr[2];
                if (cLen2 > 1e-10f) {
                    float cLen = f_sqrt(cLen2);
                    Vec3 nW = q_rot(jFrameA, {cArr[0]/cLen, cArr[1]/cLen, cArr[2]/cLen});
                    float alphaC = hasHard ? (5e-4f) : (invH2 / f_max(sprMax, 1e-4f));
                    apply_xpbd_pos_corr(a4, b4, tA, tB, rA, rB, nW, cLen * 0.7f, alphaC);
                }
            }

            // 2b. Single 3D Angular Limit/Spring Projection
            {
                Quat qA = {g_quat[a4+0], g_quat[a4+1], g_quat[a4+2], g_quat[a4+3]};
                Quat qB = {g_quat[b4+0], g_quat[b4+1], g_quat[b4+2], g_quat[b4+3]};
                Quat jFrameA = q_mul(qA, {g_jQA[j4+0], g_jQA[j4+1], g_jQA[j4+2], g_jQA[j4+3]});
                Quat jFrameB = q_mul(qB, {g_jQB[j4+0], g_jQB[j4+1], g_jQB[j4+2], g_jQB[j4+3]});
                Quat qRel = q_mul({-jFrameA.x, -jFrameA.y, -jFrameA.z, jFrameA.w}, jFrameB);
                float sg = qRel.w < 0.0f ? -2.0f : 2.0f;
                float aArr[3] = {qRel.x * sg, qRel.y * sg, qRel.z * sg};
                float cArr[3] = {0.0f, 0.0f, 0.0f};
                float sprMax = 0.0f;
                bool hasHard = false;
                for (int ax = 0; ax < 3; ax++) {
                    float lo = g_jAngLo[j4+ax], hi = g_jAngHi[j4+ax], e = aArr[ax];
                    if (lo >= hi - 1e-6f) { cArr[ax] = e - lo; hasHard = true; }
                    else if (e < lo) { cArr[ax] = e - lo; hasHard = true; }
                    else if (e > hi) { cArr[ax] = e - hi; hasHard = true; }
                    else if (g_jSprAng[j4+ax] > 0.0f) { cArr[ax] = e; sprMax = f_max(sprMax, g_jSprAng[j4+ax]); }
                }
                float cLen2 = cArr[0]*cArr[0] + cArr[1]*cArr[1] + cArr[2]*cArr[2];
                if (cLen2 > 1e-9f) {
                    float cLen = f_sqrt(cLen2);
                    Vec3 nW = q_rot(jFrameA, {cArr[0]/cLen, cArr[1]/cLen, cArr[2]/cLen});
                    float alphaC = hasHard ? 1e-4f : (invH2 / f_max(sprMax, 1e-4f));
                    apply_xpbd_ang_corr(a4, b4, tA, tB, nW, cLen * 0.8f, alphaC);
                }
            }
        }

        // 3. Derive velocities with Rayleigh correction-impulse damping (eliminates 1/h cyclic jitter!)
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            const int32_t type = g_meta[i4 + 0];
            if (type == 0) continue;
            if (type == 1) {
                float dvx = (g_pos[i4+0] - g_prevPos[i4+0]) * invH;
                float dvy = (g_pos[i4+1] - g_prevPos[i4+1]) * invH;
                float dvz = (g_pos[i4+2] - g_prevPos[i4+2]) * invH;
                // Blend predicted velocity with position-derived velocity (kills high-freq 1/h buzz)
                float vx = f_clamp(g_vel[i4+0] * 0.25f + dvx * 0.75f, -45.0f, 45.0f);
                float vy = f_clamp(g_vel[i4+1] * 0.25f + dvy * 0.75f, -45.0f, 45.0f);
                float vz = f_clamp(g_vel[i4+2] * 0.25f + dvz * 0.75f, -45.0f, 45.0f);
                float v2 = vx*vx + vy*vy + vz*vz;
                if (v2 < 0.09f) { vx *= 0.75f; vy *= 0.75f; vz *= 0.75f; }
                g_vel[i4+0] = vx; g_vel[i4+1] = vy; g_vel[i4+2] = vz;
            }
            Quat q = {g_quat[i4+0], g_quat[i4+1], g_quat[i4+2], g_quat[i4+3]};
            Quat pq = {g_prevQuat[i4+0], g_prevQuat[i4+1], g_prevQuat[i4+2], g_prevQuat[i4+3]};
            Quat dq = q_mul(q, {-pq.x, -pq.y, -pq.z, pq.w});
            float sg = dq.w < 0.0f ? -2.0f * invH : 2.0f * invH;
            float wx = f_clamp(g_ang[i4+0] * 0.25f + dq.x * sg * 0.75f, -25.0f, 25.0f);
            float wy = f_clamp(g_ang[i4+1] * 0.25f + dq.y * sg * 0.75f, -25.0f, 25.0f);
            float wz = f_clamp(g_ang[i4+2] * 0.25f + dq.z * sg * 0.75f, -25.0f, 25.0f);
            float w2 = wx*wx + wy*wy + wz*wz;
            if (w2 < 0.16f) { wx *= 0.75f; wy *= 0.75f; wz *= 0.75f; }
            g_ang[i4+0] = wx; g_ang[i4+1] = wy; g_ang[i4+2] = wz;
        }

        // 4. SIMD AABB Broadphase + Split-Impulse Contact Depenetration + Push-Only Velocity/Friction
        for (int32_t k = 0; k < g_numKin; k++) {
            int32_t ki = g_kinIdx[k] * 4;
            float r = g_shape[ki + 3];
            g_kinMinX[k] = g_pos[ki+0] - r; g_kinMaxX[k] = g_pos[ki+0] + r;
            g_kinMinY[k] = g_pos[ki+1] - r; g_kinMaxY[k] = g_pos[ki+1] + r;
            g_kinMinZ[k] = g_pos[ki+2] - r; g_kinMaxZ[k] = g_pos[ki+2] + r;
        }
        int32_t kinPad = (g_numKin + 3) & ~3;
        for (int32_t k = g_numKin; k < kinPad; k++) {
            g_kinMinX[k] = 1e9f; g_kinMaxX[k] = -1e9f;
            g_kinMinY[k] = 1e9f; g_kinMaxY[k] = -1e9f;
            g_kinMinZ[k] = 1e9f; g_kinMaxZ[k] = -1e9f;
        }

        int32_t numContacts = 0;
        for (int32_t i = 0; i < g_numBodies; i++) {
            const int32_t i4 = i * 4;
            if (g_meta[i4 + 0] != 1) continue;
            float px = g_pos[i4+0], py = g_pos[i4+1], pz = g_pos[i4+2];
            const float dr = g_shape[i4+3];
            const int32_t dGrp = g_meta[i4+2], dMask = g_meta[i4+3];

            const float bMinXf = px - dr, bMaxXf = px + dr;
            const float bMinYf = py - dr, bMaxYf = py + dr;
            const float bMinZf = pz - dr, bMaxZf = pz + dr;
#ifdef __wasm_simd128__
            v128_t bMinX = wasm_f32x4_splat(bMinXf), bMaxX = wasm_f32x4_splat(bMaxXf);
            v128_t bMinY = wasm_f32x4_splat(bMinYf), bMaxY = wasm_f32x4_splat(bMaxYf);
            v128_t bMinZ = wasm_f32x4_splat(bMinZf), bMaxZ = wasm_f32x4_splat(bMaxZf);

            for (int32_t k = 0; k < kinPad; k += 4) {
                v128_t ox = wasm_v128_and(wasm_f32x4_le(bMinX, wasm_v128_load(&g_kinMaxX[k])),
                                          wasm_f32x4_ge(bMaxX, wasm_v128_load(&g_kinMinX[k])));
                v128_t oy = wasm_v128_and(wasm_f32x4_le(bMinY, wasm_v128_load(&g_kinMaxY[k])),
                                          wasm_f32x4_ge(bMaxY, wasm_v128_load(&g_kinMinY[k])));
                v128_t oz = wasm_v128_and(wasm_f32x4_le(bMinZ, wasm_v128_load(&g_kinMaxZ[k])),
                                          wasm_f32x4_ge(bMaxZ, wasm_v128_load(&g_kinMinZ[k])));
                int32_t hitMask = wasm_i32x4_bitmask(wasm_v128_and(wasm_v128_and(ox, oy), oz));
                if (!hitMask) continue;
#else
            for (int32_t k = 0; k < kinPad; k += 4) {
                int32_t hitMask = 0;
                for (int lane = 0; lane < 4; lane++) {
                    int32_t idx = k + lane;
                    if (bMinXf <= g_kinMaxX[idx] && bMaxXf >= g_kinMinX[idx] &&
                        bMinYf <= g_kinMaxY[idx] && bMaxYf >= g_kinMinY[idx] &&
                        bMinZf <= g_kinMaxZ[idx] && bMaxZf >= g_kinMinZ[idx]) hitMask |= (1 << lane);
                }
                if (!hitMask) continue;
#endif

                for (int lane = 0; lane < 4; lane++) {
                    if (!(hitMask & (1 << lane))) continue;
                    int32_t col = g_kinIdx[k + lane];
                    int32_t c4 = col * 4;
                    if (!((dMask & g_meta[c4+2]) && (g_meta[c4+3] & dGrp))) continue;

                    float dynR = (g_meta[i4+1] == 1) ? f_min(g_shape[i4+0], f_min(g_shape[i4+1], g_shape[i4+2])) : g_shape[i4+0];
                    if (dynR < 0.005f) dynR = 0.02f;

                    Vec3 cPos = {g_pos[c4+0], g_pos[c4+1], g_pos[c4+2]};
                    Quat cQuat = {g_quat[c4+0], g_quat[c4+1], g_quat[c4+2], g_quat[c4+3]};
                    Vec3 loc = q_rot_inv(cQuat, {px - cPos.x, py - cPos.y, pz - cPos.z});
                    int32_t cShape = g_meta[c4 + 1];
                    float cw = g_shape[c4+0], ch = g_shape[c4+1], cd = g_shape[c4+2];
                    Vec3 closest = {0.0f, 0.0f, 0.0f};
                    float colR = 0.0f;
                    if (cShape == 0) { colR = cw; }
                    else if (cShape == 2) { closest.y = f_clamp(loc.y, -ch * 0.5f, ch * 0.5f); colR = cw; }
                    else { closest.x = f_clamp(loc.x, -cw, cw); closest.y = f_clamp(loc.y, -ch, ch); closest.z = f_clamp(loc.z, -cd, cd); }

                    Vec3 diff = v_sub(loc, closest);
                    float d2 = v_dot(diff, diff);
                    float minD = dynR + colR;
                    if (d2 < minD * minD && numContacts < MAX_CONTACTS) {
                        float dist = d2 > 1e-10f ? f_sqrt(d2) : 0.0f;
                        Vec3 nLoc = dist > 0.0f ? v_mul(diff, 1.0f / dist) : Vec3{0.0f, 1.0f, 0.0f};
                        float pen = minD - dist;
                        Vec3 nW = q_rot(cQuat, nLoc);
                        if (pen > 0.002f) {
                            float push = f_min(pen - 0.002f, 0.08f) * 0.25f;
                            px += nW.x * push; py += nW.y * push; pz += nW.z * push;
                        }
                        // Push-only velocity clamp + Coulomb friction directly on velocity (zero push/h bounce!)
                        float rvx = g_vel[i4+0] - g_vel[c4+0], rvy = g_vel[i4+1] - g_vel[c4+1], rvz = g_vel[i4+2] - g_vel[c4+2];
                        float vn = rvx * nW.x + rvy * nW.y + rvz * nW.z;
                        if (vn < 0.0f) {
                            g_vel[i4+0] -= nW.x * vn; g_vel[i4+1] -= nW.y * vn; g_vel[i4+2] -= nW.z * vn;
                            float fr = f_sqrt(g_fric[i] * g_fric[col]);
                            if (fr > 0.0f) {
                                float vtx = rvx - nW.x * vn, vty = rvy - nW.y * vn, vtz = rvz - nW.z * vn;
                                float vtL = f_sqrt(vtx*vtx + vty*vty + vtz*vtz);
                                if (vtL > 1e-5f) {
                                    float drop = f_min(vtL, fr * (-vn)) / vtL;
                                    g_vel[i4+0] -= vtx * drop; g_vel[i4+1] -= vty * drop; g_vel[i4+2] -= vtz * drop;
                                }
                            }
                        }
                        numContacts++;
                    }
                }
            }
            g_pos[i4+0] = px; g_pos[i4+1] = py; g_pos[i4+2] = pz;
        }
        lastContacts = numContacts;
    }
    return lastContacts;
}
#endif // !PGS_ONLY

} // extern "C"
