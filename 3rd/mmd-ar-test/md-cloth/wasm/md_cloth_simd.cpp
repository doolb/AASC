// MMD-AR 通用 MD 布料与表面液体 WASM SIMD / Scalar 加速内核（零 libc 依赖）
// 通过 clang++ --target=wasm32 -O3 -ffast-math -fno-exceptions -fno-rtti -nostdlib
// 分别以 -msimd128 和 -mno-simd128 编译为 md-cloth-simd.wasm 与 md-cloth-scalar.wasm。

#include <stdint.h>

#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#endif

extern unsigned char __heap_base;

namespace {

static uint32_t g_alloc_ptr = 0;

inline uint32_t get_heap_base_aligned() {
    uint32_t base = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&__heap_base));
    return (base + 15u) & ~15u;
}

inline float clampf(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

inline float minf(float a, float b) {
    return a < b ? a : b;
}

inline float maxf(float a, float b) {
    return a > b ? a : b;
}

inline float fast_tanhf(float x) {
    if (x >= 4.2f) return 1.0f;
    if (x <= -4.2f) return -1.0f;
    const float x2 = x * x;
    const float x4 = x2 * x2;
    return x * (945.0f + 105.0f * x2 + x4) / (945.0f + 420.0f * x2 + 15.0f * x4);
}

#if defined(__wasm_simd128__)
inline v128_t fast_tanh_v4(v128_t x) {
    const v128_t vLo = wasm_f32x4_splat(-4.2f);
    const v128_t vHi = wasm_f32x4_splat(4.2f);
    const v128_t xc = wasm_f32x4_min(vHi, wasm_f32x4_max(vLo, x));
    const v128_t x2 = wasm_f32x4_mul(xc, xc);
    const v128_t x4 = wasm_f32x4_mul(x2, x2);
    const v128_t num = wasm_f32x4_mul(
        xc,
        wasm_f32x4_add(
            wasm_f32x4_add(wasm_f32x4_splat(945.0f), wasm_f32x4_mul(wasm_f32x4_splat(105.0f), x2)),
            x4
        )
    );
    const v128_t den = wasm_f32x4_add(
        wasm_f32x4_add(wasm_f32x4_splat(945.0f), wasm_f32x4_mul(wasm_f32x4_splat(420.0f), x2)),
        wasm_f32x4_mul(wasm_f32x4_splat(15.0f), x4)
    );
    return wasm_f32x4_div(num, den);
}
#endif

} // namespace

extern "C" {

// 查询当前 WASM 模块是否开启了 SIMD128 指令集
int32_t cloth_has_simd() {
#if defined(__wasm_simd128__)
    return 1;
#else
    return 0;
#endif
}

// 返回 16 字节对齐的堆起始偏移
uint32_t cloth_heap_base() {
    return get_heap_base_aligned();
}

// 重置临时线性分配器游标
void cloth_alloc_reset() {
    g_alloc_ptr = get_heap_base_aligned();
}

// 分配 16 字节对齐的线性内存块
uint32_t cloth_alloc_bytes(uint32_t byte_len) {
    if (g_alloc_ptr == 0) {
        g_alloc_ptr = get_heap_base_aligned();
    }
    const uint32_t ptr = (g_alloc_ptr + 15u) & ~15u;
    g_alloc_ptr = ptr + ((byte_len + 15u) & ~15u);
    return ptr;
}

// ============================================================================
// 内核 A1：表面液体单通道 2D 网格步进（吸水 + 环向扩散 + 接触线滞留 + 重力下滑）
// out_stats: float[4] = { runoff, dripCandidateVal, dripCandidateU, dripCandidateV }
// ============================================================================
void liquid_step_channel(
    float* __restrict__ a,
    float* __restrict__ scratch,
    float* __restrict__ soaked,
    int32_t width,
    int32_t height,
    float dt,
    float viscosity,
    float tension,
    float absorption,
    float mobility,
    float pin_threshold,
    float speed,
    float diffusion,
    float absorb_rate,
    int32_t down_step,
    float* __restrict__ out_stats
) {
    const int32_t count = width * height;
    const float spread = (0.75f * mobility * diffusion) / tension;
    const float absorb_coeff = (dt * absorption * absorb_rate) / (1.0f + viscosity * 0.22f);
    const float inv_pin_span = 1.0f / maxf(pin_threshold * 2.2f, 1e-4f);
    const float edge_pin_lim = pin_threshold * 1.8f;
    const float speed_mob = speed * mobility;
    const float drip_thresh = 1.45f * tension;
    const float inv_w = 1.0f / static_cast<float>(width);
    const float inv_h = 1.0f / static_cast<float>(height);

    // 1. 初始化 scratch = a
    int32_t idx_copy = 0;
#if defined(__wasm_simd128__)
    for (; idx_copy + 4 <= count; idx_copy += 4) {
        wasm_v128_store(scratch + idx_copy, wasm_v128_load(a + idx_copy));
    }
#endif
    for (; idx_copy < count; idx_copy++) {
        scratch[idx_copy] = a[idx_copy];
    }

    float runoff = out_stats[0];
    float drip_val = out_stats[1];
    float drip_u = out_stats[2];
    float drip_v = out_stats[3];

    // 2. 逐行推进（内联 SIMD 批量跳过全干块，标量精确累加邻居避免写冲突）
#if defined(__wasm_simd128__)
    const v128_t vEps = wasm_f32x4_splat(1e-7f);
    const v128_t vZero = wasm_f32x4_splat(0.0f);
    const v128_t vOne = wasm_f32x4_splat(1.0f);
    const v128_t vAbsMax = wasm_f32x4_splat(0.40f);
    const v128_t vAbsCoeff = wasm_f32x4_splat(absorb_coeff);
    const v128_t vEdgeLim = wasm_f32x4_splat(edge_pin_lim);
    const v128_t vEdgeLow = wasm_f32x4_splat(0.28f);
    const v128_t vSpread = wasm_f32x4_splat(spread);
    const v128_t vDiffCap = wasm_f32x4_splat(0.12f);
    const v128_t vPinThr = wasm_f32x4_splat(pin_threshold);
    const v128_t vInvPinSpan = wasm_f32x4_splat(inv_pin_span);
    const v128_t vThree = wasm_f32x4_splat(3.0f);
    const v128_t vTwo = wasm_f32x4_splat(2.0f);
    const v128_t vSpeedMob = wasm_f32x4_splat(speed_mob);
    const v128_t vDownCap = wasm_f32x4_splat(0.45f);
    const v128_t vRemScale = wasm_f32x4_splat(0.65f);
    const v128_t vRemCap = wasm_f32x4_splat(0.85f);
#endif

    for (int32_t y = 0; y < height; y++) {
        const int32_t row_off = y * width;
        const int32_t next_y = y + down_step;
        const bool has_next_y = (next_y >= 0 && next_y < height);
        const int32_t next_row_off = has_next_y ? (next_y * width) : 0;

        int32_t x = 0;
#if defined(__wasm_simd128__)
        // 先处理 x = 0（环向左边界）
        if (width > 0) {
            const int32_t i = row_off;
            const float val = a[i];
            if (val >= 1e-7f) {
                const float absorb = minf(val * 0.40f, (val * absorb_coeff) / (1.0f + soaked[i]));
                scratch[i] -= absorb;
                soaked[i] += absorb;
                float rem = val - absorb;
                const int32_t left_i = row_off + (width - 1);
                const int32_t right_i = row_off + (width > 1 ? 1 : 0);
                const float edge_hold = val < edge_pin_lim ? 0.28f : 1.0f;
                const float dL = minf(rem * 0.12f, maxf(0.0f, val - a[left_i]) * spread * edge_hold);
                const float dR = minf(rem * 0.12f, maxf(0.0f, val - a[right_i]) * spread * edge_hold);
                scratch[i] -= (dL + dR);
                scratch[left_i] += dL;
                scratch[right_i] += dR;
                rem -= (dL + dR);
                const float over_pin = maxf(0.0f, (rem - pin_threshold) * inv_pin_span);
                const float pin_factor = over_pin >= 1.0f ? 1.0f : (over_pin * over_pin * (3.0f - 2.0f * over_pin));
                const float down = rem * pin_factor * minf(0.45f, speed_mob * (0.45f + minf(0.85f, rem * 0.65f)));
                scratch[i] -= down;
                if (has_next_y) {
                    scratch[next_row_off] += down;
                    if (rem > drip_thresh && rem > drip_val) {
                        drip_val = rem;
                        drip_u = 0.5f * inv_w;
                        drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                    }
                } else {
                    runoff += down;
                    if (down > 0.012f && down > drip_val * 0.1f) {
                        const float cand = down * 14.0f;
                        if (cand > drip_val) drip_val = cand;
                        drip_u = 0.5f * inv_w;
                        drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                    }
                }
            }
            x = 1;
        }

        // 中间区段 4 路 SIMD 向量化（x = 1 .. width - 5）
        for (; x + 4 <= width - 1; x += 4) {
            const int32_t i = row_off + x;
            const v128_t vVal = wasm_v128_load(a + i);
            const v128_t vActive = wasm_f32x4_ge(vVal, vEps);
            if (!wasm_v128_any_true(vActive)) {
                continue;
            }
            const v128_t vSoak = wasm_v128_load(soaked + i);
            const v128_t vAbsRaw = wasm_f32x4_div(
                wasm_f32x4_mul(vVal, vAbsCoeff),
                wasm_f32x4_add(vOne, vSoak)
            );
            const v128_t vAbs = wasm_v128_and(vActive, wasm_f32x4_min(wasm_f32x4_mul(vVal, vAbsMax), vAbsRaw));
            wasm_v128_store(soaked + i, wasm_f32x4_add(vSoak, vAbs));

            const v128_t vRem0 = wasm_f32x4_sub(vVal, vAbs);
            const v128_t vLeft = wasm_v128_load(a + i - 1);
            const v128_t vRight = wasm_v128_load(a + i + 1);
            const v128_t vEdgeHold = wasm_v128_bitselect(vEdgeLow, vOne, wasm_f32x4_lt(vVal, vEdgeLim));
            const v128_t vSp = wasm_f32x4_mul(vSpread, vEdgeHold);
            const v128_t vCap = wasm_f32x4_mul(vRem0, vDiffCap);

            const v128_t vDL = wasm_v128_and(vActive, wasm_f32x4_min(vCap, wasm_f32x4_mul(wasm_f32x4_max(vZero, wasm_f32x4_sub(vVal, vLeft)), vSp)));
            const v128_t vDR = wasm_v128_and(vActive, wasm_f32x4_min(vCap, wasm_f32x4_mul(wasm_f32x4_max(vZero, wasm_f32x4_sub(vVal, vRight)), vSp)));

            const v128_t vRem = wasm_f32x4_sub(vRem0, wasm_f32x4_add(vDL, vDR));
            const v128_t vOver = wasm_f32x4_min(vOne, wasm_f32x4_max(vZero, wasm_f32x4_mul(wasm_f32x4_sub(vRem, vPinThr), vInvPinSpan)));
            const v128_t vPin = wasm_f32x4_mul(wasm_f32x4_mul(vOver, vOver), wasm_f32x4_sub(vThree, wasm_f32x4_mul(vTwo, vOver)));
            const v128_t vRate = wasm_f32x4_min(
                vDownCap,
                wasm_f32x4_mul(vSpeedMob, wasm_f32x4_add(vDownCap, wasm_f32x4_min(vRemCap, wasm_f32x4_mul(vRem, vRemScale))))
            );
            const v128_t vDown = wasm_v128_and(vActive, wasm_f32x4_mul(wasm_f32x4_mul(vRem, vPin), vRate));

            // 自身扣减 + 左右扩散累加（向量化写入 scratch[i], scratch[i-1], scratch[i+1]）
            const v128_t vLoss = wasm_f32x4_add(wasm_f32x4_add(vAbs, wasm_f32x4_add(vDL, vDR)), vDown);
            wasm_v128_store(scratch + i, wasm_f32x4_sub(wasm_v128_load(scratch + i), vLoss));
            wasm_v128_store(scratch + i - 1, wasm_f32x4_add(wasm_v128_load(scratch + i - 1), vDL));
            wasm_v128_store(scratch + i + 1, wasm_f32x4_add(wasm_v128_load(scratch + i + 1), vDR));

            if (has_next_y) {
                wasm_v128_store(scratch + next_row_off + x, wasm_f32x4_add(wasm_v128_load(scratch + next_row_off + x), vDown));
                if (wasm_v128_any_true(wasm_f32x4_gt(vRem, wasm_f32x4_splat(maxf(drip_thresh, drip_val))))) {
                    alignas(16) float rem4[4];
                    wasm_v128_store(rem4, vRem);
                    for (int32_t lane = 0; lane < 4; lane++) {
                        if (rem4[lane] > drip_thresh && rem4[lane] > drip_val) {
                            drip_val = rem4[lane];
                            drip_u = (static_cast<float>(x + lane) + 0.5f) * inv_w;
                            drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                        }
                    }
                }
            } else {
                alignas(16) float down4[4];
                wasm_v128_store(down4, vDown);
                for (int32_t lane = 0; lane < 4; lane++) {
                    const float d = down4[lane];
                    runoff += d;
                    if (d > 0.012f && d > drip_val * 0.1f) {
                        const float cand = d * 14.0f;
                        if (cand > drip_val) drip_val = cand;
                        drip_u = (static_cast<float>(x + lane) + 0.5f) * inv_w;
                        drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                    }
                }
            }
        }
#endif

        // 标量尾部（以及无 SIMD 构建的全行循环）
        for (; x < width; x++) {
            const int32_t i = row_off + x;
            const float val = a[i];
            if (val < 1e-7f) continue;

            const float absorb = minf(val * 0.40f, (val * absorb_coeff) / (1.0f + soaked[i]));
            scratch[i] -= absorb;
            soaked[i] += absorb;
            float rem = val - absorb;

            const int32_t left_i = row_off + (x == 0 ? width - 1 : x - 1);
            const int32_t right_i = row_off + (x == width - 1 ? 0 : x + 1);
            const float edge_hold = val < edge_pin_lim ? 0.28f : 1.0f;
            const float dL = minf(rem * 0.12f, maxf(0.0f, val - a[left_i]) * spread * edge_hold);
            const float dR = minf(rem * 0.12f, maxf(0.0f, val - a[right_i]) * spread * edge_hold);
            scratch[i] -= (dL + dR);
            scratch[left_i] += dL;
            scratch[right_i] += dR;
            rem -= (dL + dR);

            const float over_pin = maxf(0.0f, (rem - pin_threshold) * inv_pin_span);
            const float pin_factor = over_pin >= 1.0f ? 1.0f : (over_pin * over_pin * (3.0f - 2.0f * over_pin));
            const float down = rem * pin_factor * minf(0.45f, speed_mob * (0.45f + minf(0.85f, rem * 0.65f)));
            scratch[i] -= down;
            if (has_next_y) {
                scratch[next_row_off + x] += down;
                if (rem > drip_thresh && rem > drip_val) {
                    drip_val = rem;
                    drip_u = (static_cast<float>(x) + 0.5f) * inv_w;
                    drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                }
            } else {
                runoff += down;
                if (down > 0.012f && down > drip_val * 0.1f) {
                    const float cand = down * 14.0f;
                    if (cand > drip_val) drip_val = cand;
                    drip_u = (static_cast<float>(x) + 0.5f) * inv_w;
                    drip_v = (static_cast<float>(y) + 0.5f) * inv_h;
                }
            }
        }
    }

    // 3. 回写 a = scratch
    int32_t idx_wb = 0;
#if defined(__wasm_simd128__)
    for (; idx_wb + 4 <= count; idx_wb += 4) {
        wasm_v128_store(a + idx_wb, wasm_v128_load(scratch + idx_wb));
    }
#endif
    for (; idx_wb < count; idx_wb++) {
        a[idx_wb] = scratch[idx_wb];
    }

    out_stats[0] = runoff;
    out_stats[1] = drip_val;
    out_stats[2] = drip_u;
    out_stats[3] = drip_v;
}

// ============================================================================
// 内核 A2：表面液体蒸发衰减 + 总质量统计 + RGBA 贴图打包（4 路 SIMD 向量化）
// out_stats: float[2] = { deltaEvaporated, remainingMass }
// ============================================================================
void liquid_evap_and_pack(
    float* __restrict__ surface,
    float* __restrict__ soaked,
    float* __restrict__ foam,
    float* __restrict__ slime,
    uint8_t* __restrict__ rgba,
    int32_t count,
    float evap_water,
    float evap_heavy,
    float* __restrict__ out_stats
) {
    float delta_evap = 0.0f;
    float remaining = 0.0f;
    int32_t i = 0;

#if defined(__wasm_simd128__)
    const v128_t vEvapW = wasm_f32x4_splat(evap_water);
    const v128_t vEvapWk = wasm_f32x4_splat(evap_water * 0.65f);
    const v128_t vEvapWMin = wasm_f32x4_splat(1e-4f * evap_water);
    const v128_t vEvapH = wasm_f32x4_splat(evap_heavy);
    const v128_t vSlimeK = wasm_f32x4_splat(1.15f);
    const v128_t vFoamK = wasm_f32x4_splat(0.85f);
    const v128_t vScaleR = wasm_f32x4_splat(165.0f);
    const v128_t vScaleG = wasm_f32x4_splat(155.0f);
    const v128_t vScaleB = wasm_f32x4_splat(1.6f);
    const v128_t v127 = wasm_f32x4_splat(127.0f);
    const v128_t v128 = wasm_f32x4_splat(128.0f);
    const v128_t v255 = wasm_f32x4_splat(255.0f);
    const v128_t vZero = wasm_f32x4_splat(0.0f);
    const v128_t vHalf = wasm_f32x4_splat(0.5f);

    v128_t vEvapSum = vZero;
    v128_t vRemSum = vZero;

    for (; i + 4 <= count; i += 4) {
        v128_t vS = wasm_v128_load(surface + i);
        v128_t vK = wasm_v128_load(soaked + i);
        v128_t vF = wasm_v128_load(foam + i);
        v128_t vL = wasm_v128_load(slime + i);

        if (evap_water > 0.0f) {
            const v128_t dS = wasm_f32x4_min(vS, wasm_f32x4_add(wasm_f32x4_mul(vS, vEvapW), vEvapWMin));
            const v128_t dK = wasm_f32x4_min(vK, wasm_f32x4_add(wasm_f32x4_mul(vK, vEvapWk), vEvapWMin));
            vS = wasm_f32x4_sub(vS, dS);
            vK = wasm_f32x4_sub(vK, dK);
            wasm_v128_store(surface + i, vS);
            wasm_v128_store(soaked + i, vK);
            vEvapSum = wasm_f32x4_add(vEvapSum, wasm_f32x4_add(dS, dK));
        }
        if (evap_heavy > 0.0f) {
            const v128_t dF = wasm_f32x4_min(vF, wasm_f32x4_mul(vF, vEvapH));
            const v128_t dL = wasm_f32x4_min(vL, wasm_f32x4_mul(vL, vEvapH));
            vF = wasm_f32x4_sub(vF, dF);
            vL = wasm_f32x4_sub(vL, dL);
            wasm_v128_store(foam + i, vF);
            wasm_v128_store(slime + i, vL);
            vEvapSum = wasm_f32x4_add(vEvapSum, wasm_f32x4_add(dF, dL));
        }

        vRemSum = wasm_f32x4_add(vRemSum, wasm_f32x4_add(wasm_f32x4_add(vS, vK), wasm_f32x4_add(vF, vL)));

        // RGBA 打包
        const v128_t vFilm = wasm_f32x4_add(vS, wasm_f32x4_add(wasm_f32x4_mul(vL, vSlimeK), wasm_f32x4_mul(vF, vFoamK)));
        const v128_t vRf = wasm_f32x4_min(v255, wasm_f32x4_max(vZero, wasm_f32x4_add(wasm_f32x4_mul(vK, vScaleR), vHalf)));
        const v128_t vGf = wasm_f32x4_min(v255, wasm_f32x4_max(vZero, wasm_f32x4_add(wasm_f32x4_mul(vFilm, vScaleG), vHalf)));
        const v128_t vTh = fast_tanh_v4(wasm_f32x4_mul(wasm_f32x4_sub(vF, vL), vScaleB));
        const v128_t vBf = wasm_f32x4_min(v255, wasm_f32x4_max(vZero, wasm_f32x4_add(wasm_f32x4_add(v128, wasm_f32x4_mul(v127, vTh)), vHalf)));

        alignas(16) int32_t r4[4], g4[4], b4[4];
        wasm_v128_store(r4, wasm_i32x4_trunc_sat_f32x4(vRf));
        wasm_v128_store(g4, wasm_i32x4_trunc_sat_f32x4(vGf));
        wasm_v128_store(b4, wasm_i32x4_trunc_sat_f32x4(vBf));

        for (int32_t lane = 0; lane < 4; lane++) {
            const int32_t o = (i + lane) * 4;
            rgba[o] = static_cast<uint8_t>(r4[lane]);
            rgba[o + 1] = static_cast<uint8_t>(g4[lane]);
            rgba[o + 2] = static_cast<uint8_t>(b4[lane]);
            rgba[o + 3] = 255;
        }
    }

    alignas(16) float e4[4], m4[4];
    wasm_v128_store(e4, vEvapSum);
    wasm_v128_store(m4, vRemSum);
    delta_evap = e4[0] + e4[1] + e4[2] + e4[3];
    remaining = m4[0] + m4[1] + m4[2] + m4[3];
#endif

    for (; i < count; i++) {
        float s = surface[i];
        float k = soaked[i];
        float f = foam[i];
        float l = slime[i];
        if (evap_water > 0.0f) {
            const float ds = minf(s, s * evap_water + 1e-4f * evap_water);
            const float dk = minf(k, k * evap_water * 0.65f + 1e-4f * evap_water);
            s -= ds;
            k -= dk;
            surface[i] = s;
            soaked[i] = k;
            delta_evap += ds + dk;
        }
        if (evap_heavy > 0.0f) {
            const float df = minf(f, f * evap_heavy);
            const float dl = minf(l, l * evap_heavy);
            f -= df;
            l -= dl;
            foam[i] = f;
            slime[i] = l;
            delta_evap += df + dl;
        }
        remaining += s + k + f + l;

        const float film = s + l * 1.15f + f * 0.85f;
        const int32_t o = i * 4;
        rgba[o] = static_cast<uint8_t>(clampf(k * 165.0f + 0.5f, 0.0f, 255.0f));
        rgba[o + 1] = static_cast<uint8_t>(clampf(film * 155.0f + 0.5f, 0.0f, 255.0f));
        rgba[o + 2] = static_cast<uint8_t>(clampf(128.0f + 127.0f * fast_tanhf((f - l) * 1.6f) + 0.5f, 0.0f, 255.0f));
        rgba[o + 3] = 255;
    }

    out_stats[0] = delta_evap;
    out_stats[1] = remaining;
}

// ============================================================================
// 内核 B1：贴身丝袜 Rest Surface 蒙皮重心插值同步（每帧 O(N)）
// ============================================================================
void hosiery_sync_rest_surface(
    const float* __restrict__ body_pos,
    const uint32_t* __restrict__ body_idx,
    const float* __restrict__ body_normals,
    const int32_t* __restrict__ bind_tris,
    const float* __restrict__ bind_bary,
    float* __restrict__ rest_pos,
    float* __restrict__ rest_normals,
    int32_t vertex_count,
    int32_t tri_count,
    float target_gap
) {
    for (int32_t i = 0; i < vertex_count; i++) {
        const int32_t t = bind_tris[i];
        if (t < 0 || t >= tri_count) continue;
        const int32_t o = i * 3;
        const int32_t tb = t * 3;
        const uint32_t i0 = body_idx[tb] * 3u;
        const uint32_t i1 = body_idx[tb + 1] * 3u;
        const uint32_t i2 = body_idx[tb + 2] * 3u;
        const float u = bind_bary[o];
        const float v = bind_bary[o + 1];
        const float w = bind_bary[o + 2];
        const float nx = body_normals[tb];
        const float ny = body_normals[tb + 1];
        const float nz = body_normals[tb + 2];
        rest_normals[o] = nx;
        rest_normals[o + 1] = ny;
        rest_normals[o + 2] = nz;
        rest_pos[o] = body_pos[i0] * u + body_pos[i1] * v + body_pos[i2] * w + nx * target_gap;
        rest_pos[o + 1] = body_pos[i0 + 1] * u + body_pos[i1 + 1] * v + body_pos[i2 + 1] * w + ny * target_gap;
        rest_pos[o + 2] = body_pos[i0 + 2] * u + body_pos[i1 + 2] * v + body_pos[i2 + 2] * w + nz * target_gap;
    }
}

// ============================================================================
// 内核 B2：贴身丝袜局部活跃补丁 XPBD 边约束投影（带 lambda 柔度乘子）
// ============================================================================
void hosiery_xpbd_edges(
    float* __restrict__ positions,
    const float* __restrict__ inv_mass,
    const int32_t* __restrict__ edge_a,
    const int32_t* __restrict__ edge_b,
    const float* __restrict__ edge_rest_len,
    const float* __restrict__ edge_compliance,
    float* __restrict__ edge_lambda,
    const int32_t* __restrict__ active_edges,
    int32_t active_edge_count,
    float inv_dt_sq
) {
    for (int32_t idx = 0; idx < active_edge_count; idx++) {
        const int32_t e = active_edges[idx];
        const int32_t ia = edge_a[e];
        const int32_t ib = edge_b[e];
        const float wa = inv_mass[ia];
        const float wb = inv_mass[ib];
        const float w_sum = wa + wb;
        if (w_sum <= 0.0f) continue;

        const int32_t oa = ia * 3;
        const int32_t ob = ib * 3;
        const float dx = positions[oa] - positions[ob];
        const float dy = positions[oa + 1] - positions[ob + 1];
        const float dz = positions[oa + 2] - positions[ob + 2];
        const float len = __builtin_sqrtf(dx * dx + dy * dy + dz * dz);
        if (len < 1e-8f) continue;

        const float alpha = edge_compliance[e] * inv_dt_sq;
        const float dl = (edge_rest_len[e] - len - alpha * edge_lambda[e]) / (w_sum + alpha);
        edge_lambda[e] += dl;
        const float corr = dl / len;
        const float c_a = corr * wa;
        const float c_b = corr * wb;
        positions[oa] += dx * c_a;
        positions[oa + 1] += dy * c_a;
        positions[oa + 2] += dz * c_a;
        positions[ob] -= dx * c_b;
        positions[ob + 1] -= dy * c_b;
        positions[ob + 2] -= dz * c_b;
    }
}

// ============================================================================
// 内核 C：通用 MD 布料 XPBD 距离约束组投影（供 md-cloth-solver 图着色组调用）
// ============================================================================
void cloth_xpbd_group(
    float* __restrict__ positions,
    const float* __restrict__ inv_mass,
    const int32_t* __restrict__ edge_a,
    const int32_t* __restrict__ edge_b,
    const float* __restrict__ edge_rest_len,
    const float* __restrict__ edge_compliance,
    int32_t edge_count,
    float inv_dt_sq
) {
    for (int32_t k = 0; k < edge_count; k++) {
        const int32_t ia = edge_a[k];
        const int32_t ib = edge_b[k];
        const float wa = inv_mass[ia];
        const float wb = inv_mass[ib];
        const float w_sum = wa + wb;
        if (w_sum <= 0.0f) continue;

        const int32_t oa = ia * 3;
        const int32_t ob = ib * 3;
        const float dx = positions[ob] - positions[oa];
        const float dy = positions[ob + 1] - positions[oa + 1];
        const float dz = positions[ob + 2] - positions[oa + 2];
        const float len = __builtin_sqrtf(dx * dx + dy * dy + dz * dz);
        if (len <= 1e-7f) continue;

        const float alpha = edge_compliance[k] * inv_dt_sq;
        const float diff = (len - edge_rest_len[k]) / (w_sum + alpha);
        const float corr = diff / len;
        const float c_a = corr * wa;
        const float c_b = corr * wb;
        positions[oa] += dx * c_a;
        positions[oa + 1] += dy * c_a;
        positions[oa + 2] += dz * c_a;
        positions[ob] -= dx * c_b;
        positions[ob + 1] -= dy * c_b;
        positions[ob + 2] -= dz * c_b;
    }
}

} // extern "C"
