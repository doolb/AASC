// 独立的关节坐标位置动力学。每个模型独占一份 WASM 内存，世界单位为米。
// 向量和四元数共用四条 SIMD 通道，位置与方向的第四通道始终为零。
using V = float __attribute__((vector_size(16)));
#define IMPORT(name) __attribute__((import_module("math"), import_name(#name)))
extern "C" {
IMPORT(sin) float sine(float);
IMPORT(cos) float cosine(float);
IMPORT(asin) float arcsine(float);
IMPORT(atan2) float angle(float, float);
}
constexpr int CAP = 24;
constexpr float dt = 1.f / 90;
constexpr V I = {0, 0, 0, 1}, Y = {0, 1, 0, 0};
float clamp(float x, float a = 0, float b = 1) {
    return x < a ? a : x > b ? b : x;
}
float dot(V a, V b) {
    V v = a * b;
    return v[0] + v[1] + v[2];
}
float length(V a) {
    return __builtin_sqrtf(dot(a, a));
}
V bound(V a, float m) {
    float l = length(a);
    return l > m ? a * (m / l) : a;
}
V xyz(V a) {
    a[3] = 0;
    return a;
}
V cross(V a, V b) {
    V u = __builtin_shufflevector(a, a, 1, 2, 0, 3), v = __builtin_shufflevector(b, b, 1, 2, 0, 3);
    V c = a * v - u * b;
    return __builtin_shufflevector(c, c, 1, 2, 0, 3);
}
V inv(V q) {
    return q * V{-1, -1, -1, 1};
}
V norm(V q) {
    float n = dot(q, q) + q[3] * q[3];
    return n > 1e-12f ? q / __builtin_sqrtf(n) : I;
}
V mul(V a, V b) {
    V r = a * b[3] + b * a[3] + cross(a, b);
    r[3] = a[3] * b[3] - dot(a, b);
    return r;
}
V rotate(V q, V v) {
    return v + 2.f * cross(q, cross(q, v) + q[3] * v);
}
V increment(V r) {
    return norm(I + r * .5f);
}
V error(V a, V b) {
    V q = mul(a, inv(b));
    return xyz(q) * (q[3] < 0 ? -2.f : 2.f);
}
V axisQ(int k, float a) {
    V q = {};
    q[k] = sine(.5f * a);
    q[3] = cosine(.5f * a);
    return q;
}

// 与 JS 每骨 48 个 float 的输入输出布局一致，第四分量可存放独立标量。
struct Row {
    V parentMassRadiusHinge, offset, frame, low, high, base, animation, goal, rotation, drive, position,
        orientation;
};
static_assert(sizeof(Row) == 48 * sizeof(float));
struct Body {
    int parent, hinge;
    float mobility;
    V arm, local, rest, omega, previous, basis, start, end;
    V guide, guideVelocity;
    bool guided;
};
static Row rows[CAP];
static Body bones[CAP];
static int count, contacts;
static V root, velocity;
static float floorY;
static bool movable, turnable;
extern "C" Row *buffer() {
    return rows;
}
extern "C" int capacity() {
    return CAP;
}

// 与显示端 XYZ 欧拉角和铰链约束保持同一坐标系，铰链只允许绕绑定轴旋转。
V limited(int i, V q) {
    if (!i)
        return norm(q);
    auto &b = bones[i];
    auto &r = rows[i];
    if (b.hinge >= 0) {
        int k = b.hinge;
        float a = 2 * angle(q[k] * (q[3] < 0 ? -1 : 1), __builtin_fabsf(q[3]));
        return axisQ(k, clamp(a, r.low[k], r.high[k]));
    }
    q = norm(q);
    float x = q[0], y = q[1], z = q[2], w = q[3], s = 2 * (x * z + w * y);
    bool pole = __builtin_fabsf(s) > .9999999f;
    V a = {pole ? angle(2 * (y * z + w * x), 1 - 2 * (x * x + z * z))
                : angle(2 * (w * x - y * z), 1 - 2 * (x * x + y * y)),
           arcsine(clamp(s, -1, 1)), pole ? 0.f : angle(2 * (w * z - x * y), 1 - 2 * (y * y + z * z)), 0};
    V c = __builtin_wasm_min_f32x4(r.high, __builtin_wasm_max_f32x4(r.low, a));
    if (dot(a - c, a - c) < 1e-14f)
        return q;
    return mul(mul(axisQ(0, c[0]), axisQ(1, c[1])), axisQ(2, c[2]));
}
void forward() {
    for (int i = 0; i < count; i++) {
        auto &b = bones[i];
        auto &r = rows[i];
        if (i) {
            auto &p = rows[b.parent];
            b.basis = mul(p.orientation, r.frame);
            r.position = p.position + rotate(p.orientation, b.arm);
        } else {
            b.basis = I;
            r.position = root;
        }
        r.orientation = norm(mul(b.basis, b.local));
        // 胶囊总长等于骨段长度，端球向内缩，防止小腿代理越过脚踝将站姿顶离地面。
        V half = rotate(r.orientation, r.offset);
        V extent = half * clamp(1.f - r.parentMassRadiusHinge[2] / (length(half) + 1e-10f));
        b.start = r.position + half - extent;
        b.end = r.position + half + extent;
    }
}
void animate() {
    for (int i = 0; i < count; i++) {
        auto &b = bones[i];
        auto &r = rows[i];
        if (!i) {
            b.rest = r.animation;
            continue;
        }
        auto &p = rows[b.parent];
        b.arm = rotate(inv(p.animation), r.base - p.base);
        b.rest = limited(i, mul(inv(mul(p.animation, r.frame)), r.animation));
    }
}
extern "C" int init(int n, float level) {
    if (n < 1 || n > CAP)
        return 0;
    count = n;
    floorY = level;
    root = rows[0].base;
    velocity = V{};
    contacts = 0;
    for (int i = 0; i < n; i++) {
        auto &b = bones[i];
        V info = rows[i].parentMassRadiusHinge;
        b.parent = int(info[0]);
        b.hinge = int(info[3]);
        if (b.parent >= i || (i && b.parent < 0) || b.hinge > 2)
            return 0;
        b.mobility = 1.f / (.35f + info[1]);
        b.omega = V{};
        b.guided = false;
    }
    animate();
    for (int i = 0; i < n; i++)
        bones[i].local = bones[i].rest;
    forward();
    return 1;
}

// 对位置约束沿祖先链计算雅可比。躯干质量较大，优先弯曲肘膝，余量再分给肩和脊柱。
void pull(int i, V point, V diff, float gain, int stop = -1, float upstream = 1.f) {
    float distance = length(diff);
    if (distance < .00005f)
        return;
    V dir = diff / distance, gradient[CAP];
    float weight[CAP];
    bool translate = movable && stop < 0;
    float linear = translate ? .035f : 0, den = .00035f + linear;
    int first = i, depth = 0;
    for (int k = first; k > stop; k = bones[k].parent) {
        auto &b = bones[k];
        V g = rotate(inv(b.basis), cross(point - rows[k].position, dir));
        if (b.hinge >= 0) {
            float a = g[b.hinge];
            g = V{};
            g[b.hinge] = a;
        }
        gradient[k] = g;
        weight[k] = (!k && !turnable) ? 0 : b.mobility;
        if (depth++ >= 2)
            weight[k] *= upstream;
        // 近伸直时径向误差不能沿切向放大，加入与力臂长度相关的正则项。
        V lever = point - rows[k].position;
        den += weight[k] * (dot(g, g) + .32f * dot(lever, lever));
    }
    float impulse = gain * clamp(distance, 0, .045f) / den;
    for (int k = first; k > stop; k = bones[k].parent) {
        auto &b = bones[k];
        V change = bound(gradient[k] * (impulse * weight[k]), .085f);
        if (dot(change, change) > 1e-12f)
            b.local = limited(k, mul(increment(change), b.local));
    }
    root += dir * (linear * impulse);
}
// 两胶囊轴线的最近点，允许球形末端、平行线段和共线重叠。
bool separate(int i, int j) {
    auto &a = rows[i];
    auto &b = rows[j];
    V p = bones[i].start, q = bones[j].start;
    V u = bones[i].end - p, v = bones[j].end - q, w = p - q;
    float radius = a.parentMassRadiusHinge[2] + b.parentMassRadiusHinge[2];
    float aa = dot(u, u), bb = dot(u, v), cc = dot(v, v), d = dot(u, w), e = dot(v, w);
    float det = aa * cc - bb * bb;
    float s = det > 1e-12f ? clamp((bb * e - cc * d) / det) : 0;
    float t = cc > 1e-12f ? clamp((bb * s + e) / cc) : 0;
    s = aa > 1e-12f ? clamp((bb * t - d) / aa) : 0;
    V x = p + u * s, y = q + v * t, n = x - y;
    float dist = length(n);
    if (dist >= radius - .0001f)
        return false;
    if (dist < 1e-6f) {
        n = a.base - b.base;
        n = length(n) > 1e-6f ? n / length(n) : V{1, 0, 0, 0};
    } else
        n /= dist;
    int m = i, k = j;
    while (m != k) {
        if (m > k)
            m = bones[m].parent;
        else
            k = bones[k].parent;
    }
    // 只让共同祖先以下的关节分离，避免自碰撞产生整身平移。
    V push = n * (radius - dist);
    pull(i, x, push, j == m ? .8f : .4f, m);
    pull(j, y, -push, .4f, m);
    return true;
}
void collide() {
    for (int i = 0; i < count; i++) {
        auto &a = rows[i];
        auto &b = bones[i];
        V p = b.start[1] < b.end[1] ? b.start : b.end;
        float depth = floorY + a.parentMassRadiusHinge[2] - p[1];
        if (depth > 0) {
            contacts++;
            if (movable)
                root += Y * depth;
            else
                pull(i, p, Y * depth, .7f);
            forward();
        }
        for (int j = 0; j < i; j++) {
            // 跳过关节邻接及直接共用关节的代理，避免关节自身被挤开。
            if (b.parent == j || bones[b.parent].parent == j || b.parent == bones[j].parent)
                continue;
            if (separate(i, j)) {
                contacts++;
                forward();
            }
        }
    }
}
// 对接近伸直的双段肢体，用余弦定理给出弯曲方向，避免雅可比在直线位置退化。
void bend(int i, V goal, float strength) {
    int k = bones[i].parent;
    if (k <= 0 || bones[k].hinge < 0 || rows[k].drive[0] > 0 || rows[k].drive[1] > 0)
        return;
    auto &b = bones[k];
    auto &r = rows[k];
    int axis = b.hinge;
    float a = length(b.arm), c = length(bones[i].arm), d = length(goal - rows[b.parent].position);
    if (a * c < 1e-6f || d > a + c)
        return;
    float flex = 1.570796327f - arcsine(clamp((d * d - a * a - c * c) / (2 * a * c), -1, 1));
    if (-r.low[axis] > r.high[axis])
        flex = -flex;
    V target = axisQ(axis, clamp(flex, r.low[axis], r.high[axis]));
    b.local = limited(k, mul(increment(bound(error(target, b.local) * strength, .12f)), b.local));
}
// 固定步隐式弹簧。指针跳变时限制引导点速度，沿关节链传力仍由约束求解。
void guideTarget(int i) {
    auto &b = bones[i];
    const auto &r = rows[i];
    if (!r.drive[3] || !r.drive[0]) {
        b.guided = false;
        b.guide = r.goal;
        return;
    }
    if (!b.guided) {
        b.guide = r.position;
        b.guideVelocity = V{};
        b.guided = true;
    }
    float frequency = 32.f + 20.f * clamp(r.drive[0], 0, 2);
    float damping = clamp(.58f + .34f * r.drive[2], .6f, 1.6f);
    float spring = dt * frequency * frequency;
    b.guideVelocity = bound((b.guideVelocity + (r.goal - b.guide) * spring) /
                                (1.f + dt * (2.f * damping * frequency + spring)),
                            3.5f);
    b.guide += b.guideVelocity * dt;
}

extern "C" int step(int steps, int gravity, int freeRoot) {
    if (!count || steps < 0 || steps > 8)
        return -1;
    animate();
    contacts = 0;
    auto &base = rows[0];
    movable = freeRoot && !base.drive[0];
    turnable = freeRoot || base.drive[1] > 0;
    for (int sub = 0; sub < steps; sub++) {
        for (int i = 0; i < count; i++)
            guideTarget(i);
        V old = root;
        if (movable) {
            velocity *= 1.f / (1.f + dt * base.drive[2] * 3);
            if (gravity)
                velocity -= Y * (9.81f * dt);
            root += velocity * dt;
        } else if (base.drive[0])
            root += bound((bones[0].guide - root) * clamp(.23f * base.drive[0]), .028f);
        else
            root = base.base;
        for (int i = 0; i < count; i++) {
            auto &b = bones[i];
            auto &r = rows[i];
            b.previous = b.local;
            b.omega *= 1.f / (1.f + dt * 24 * r.drive[2]);
            // 姿态回正、重力力矩与角速度在关节坐标系内积分。
            V change = b.omega * dt + error(b.rest, b.local) * .038f;
            if (gravity && i)
                change += rotate(inv(b.basis), cross(rotate(r.orientation, r.offset), -Y)) *
                          (9.81f * dt * dt / (.015f + dot(r.offset, r.offset)));
            b.local = (!i && !turnable) ? b.rest : limited(i, mul(increment(bound(change, .15f)), b.local));
        }
        forward();
        for (int i = 1; i < count; i++)
            if (rows[i].drive[0] > 0)
                bend(i, bones[i].guide, clamp(rows[i].drive[0] * .38f));
        for (int pass = 0; pass < 5; pass++) {
            forward();
            for (int z = 0; z < count; z++) {
                int i = pass % 2 ? count - 1 - z : z;
                auto &r = rows[i];
                auto &b = bones[i];
                // 非显式动画目标在容差内不再反复重算整条骨架。
                if (i && r.drive[0] > 0 && length(b.guide - r.position) > .00005f) {
                    // 小范围调整以末端两级关节为主，拉远时逐渐调动肩胸。
                    float upstream = b.guided ? .55f + .85f * clamp(length(r.goal - r.position) / .18f) : 1.f;
                    pull(b.parent, r.position, b.guide - r.position, clamp(.65f * r.drive[0], 0, .9f), -1, upstream);
                    forward();
                }
                if (r.drive[1] > 0) {
                    V change = rotate(inv(b.basis), error(r.rotation, r.orientation));
                    if (dot(change, change) < 1e-8f)
                        continue;
                    b.local =
                        limited(i, mul(increment(bound(change * clamp(.55f * r.drive[1]), .10f)), b.local));
                    forward();
                }
            }
            collide();
        }
        velocity = movable ? bound((root - old) / dt, 3.f) : V{};
        for (int i = 0; i < count; i++) {
            auto &b = bones[i];
            b.omega = bound(error(b.local, b.previous) / dt, 8.f);
        }
    }
    return contacts;
}
