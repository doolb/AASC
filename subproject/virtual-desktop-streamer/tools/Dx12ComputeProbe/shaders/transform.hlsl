// 一个线程负责一个独立4×4残差块；使用整数蝶形，与CPU矩阵乘法交叉验证。
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint BlockCount; };
StructuredBuffer<int> Residuals : register(t0);
RWStructuredBuffer<int> Coefficients : register(u0);
int4 Butterfly(int4 v) {
    int a = v.x + v.w, b = v.y + v.z;
    int c = v.y - v.z, d = v.x - v.w;
    return int4(a + b, 2 * d + c, a - b, d - 2 * c);
}
[numthreads(64, 1, 1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint block = id.x;
    if (block >= BlockCount) return;
    uint start = block * 16;
    int4 rows[4];
    [unroll] for (uint y = 0; y < 4; ++y) {
        uint i = start + y * 4;
        rows[y] = Butterfly(int4(Residuals[i], Residuals[i+1], Residuals[i+2], Residuals[i+3]));
    }
    [unroll] for (uint x = 0; x < 4; ++x) {
        int4 column = Butterfly(int4(rows[0][x], rows[1][x], rows[2][x], rows[3][x]));
        [unroll] for (uint y = 0; y < 4; ++y) Coefficients[start + y*4 + x] = column[y];
    }
}
