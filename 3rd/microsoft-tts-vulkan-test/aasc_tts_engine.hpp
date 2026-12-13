#pragma once
// 纯 C++17 声学引擎。仅加载导出的本地权重，不创建进程、不动态加载共享库。
#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <numeric>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>
#if defined(__SSE2__)
#include <emmintrin.h>
#if defined(__SSSE3__)
#include <tmmintrin.h>
#endif
#elif defined(__aarch64__)
#include <arm_neon.h>
#endif
namespace aasc_tts {
inline void require(bool value) {
    if (!value) throw std::runtime_error("invalid");
}
// 最小完整 JSON 解析器，区分整数、浮点和布尔，避免把 true 当作音素或语速。
struct Json {
    enum Kind { Null, Bool, Number, String, Array, Object } kind = Null;
    double number = 0;
    bool integer = false;
    std::string str;
    std::vector<Json> array;
    std::map<std::string, Json> object;
    const Json &operator[](const std::string &key) const {
        static const Json empty;
        auto it = object.find(key);
        return it == object.end() ? empty : it->second;
    }
    const Json &operator[](size_t i) const { return array.at(i); }
    int64_t i() const {
        require(kind == Number && integer && number >= -9e15 && number <= 9e15);
        return int64_t(number);
    }
    double n() const {
        require(kind == Number && std::isfinite(number));
        return number;
    }
    std::string s() const {
        require(kind == String);
        return str;
    }
};
inline void utf8(std::string &out, unsigned c) {
    if (c < 128) {
        out += char(c);
        return;
    }
    if (c < 2048) {
        out += char(192 | (c >> 6));
        out += char(128 | (c & 63));
        return;
    }
    if (c < 65536) {
        out += char(224 | (c >> 12));
        out += char(128 | ((c >> 6) & 63));
        out += char(128 | (c & 63));
        return;
    }
    out += char(240 | (c >> 18));
    out += char(128 | ((c >> 12) & 63));
    out += char(128 | ((c >> 6) & 63));
    out += char(128 | (c & 63));
}
struct Parser {
    const std::string &text;
    size_t pos = 0;
    void space() {
        while (pos < text.size() && (text[pos] == ' ' || text[pos] == '\n' || text[pos] == '\r' || text[pos] == '\t'))
            ++pos;
    }
    char take() {
        require(pos < text.size());
        return text[pos++];
    }
    unsigned hex() {
        unsigned value = 0;
        for (int i = 0; i < 4; ++i) {
            char c = take();
            int n = c >= '0' && c <= '9'   ? c - '0'
                    : c >= 'a' && c <= 'f' ? c - 'a' + 10
                    : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                           : -1;
            require(n >= 0);
            value = value * 16 + n;
        }
        return value;
    }
    std::string string() {
        require(take() == '"');
        std::string out;
        while (true) {
            unsigned char c = take();
            if (c == '"') break;
            require(c >= 32);
            if (c != '\\') {
                out += char(c);
                if (c >= 128) {
                    int extra = c >= 0xc2 && c <= 0xdf   ? 1
                                : c >= 0xe0 && c <= 0xef ? 2
                                : c >= 0xf0 && c <= 0xf4 ? 3
                                                         : -1;
                    require(extra > 0);
                    unsigned code = c & ((1u << (6 - extra)) - 1);
                    for (int i = 0; i < extra; ++i) {
                        unsigned char next = take();
                        require((next & 192) == 128);
                        out += char(next);
                        code = (code << 6) | (next & 63);
                    }
                    require(code >= (extra == 1   ? 128u
                                     : extra == 2 ? 2048u
                                                  : 65536u) &&
                            code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff));
                }
                continue;
            }
            switch (take()) {
            case '"':
                out += '"';
                break;
            case '\\':
                out += '\\';
                break;
            case '/':
                out += '/';
                break;
            case 'b':
                out += '\b';
                break;
            case 'f':
                out += '\f';
                break;
            case 'n':
                out += '\n';
                break;
            case 'r':
                out += '\r';
                break;
            case 't':
                out += '\t';
                break;
            case 'u': {
                unsigned u = hex();
                if (u >= 0xd800 && u <= 0xdbff) {
                    size_t saved = pos;
                    if (text.compare(pos, 2, "\\u") == 0) {
                        pos += 2;
                        unsigned v = hex();
                        if (v >= 0xdc00 && v <= 0xdfff) u = 0x10000 + (u - 0xd800) * 1024 + v - 0xdc00;
                        else pos = saved;
                    }
                }
                utf8(out, u);
                break;
            }
            default:
                require(false);
            }
        }
        return out;
    }
    Json value(int depth = 0) {
        require(depth < 128);
        space();
        require(pos < text.size());
        Json out;
        char c = text[pos];
        if (c == '"') {
            out.kind = Json::String;
            out.str = string();
            return out;
        }
        if (c == '[' || c == '{') {
            ++pos;
            bool obj = c == '{';
            out.kind = obj ? Json::Object : Json::Array;
            space();
            if (pos < text.size() && text[pos] == (obj ? '}' : ']')) {
                ++pos;
                return out;
            }
            while (true) {
                space();
                std::string key;
                if (obj) {
                    key = string();
                    space();
                    require(take() == ':');
                }
                Json v = value(depth + 1);
                if (obj) out.object[key] = std::move(v);
                else out.array.push_back(std::move(v));
                space();
                char next = take();
                if (next == (obj ? '}' : ']')) break;
                require(next == ',');
            }
            return out;
        }
        for (const auto &word : {std::string("null"), std::string("true"), std::string("false")}) {
            if (text.compare(pos, word.size(), word) == 0) {
                pos += word.size();
                if (word != "null") {
                    out.kind = Json::Bool;
                    out.number = word == "true";
                }
                return out;
            }
        }
        size_t start = pos;
        if (text[pos] == '-') ++pos;
        require(pos < text.size());
        if (text[pos] == '0') ++pos;
        else {
            require(text[pos] >= '1' && text[pos] <= '9');
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
        }
        out.integer = true;
        if (pos < text.size() && text[pos] == '.') {
            out.integer = false;
            ++pos;
            size_t p = pos;
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
            require(pos > p);
        }
        if (pos < text.size() && (text[pos] == 'e' || text[pos] == 'E')) {
            out.integer = false;
            ++pos;
            if (pos < text.size() && (text[pos] == '+' || text[pos] == '-')) ++pos;
            size_t p = pos;
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
            require(pos > p);
        }
        out.kind = Json::Number;
        out.str = text.substr(start, pos - start);
        out.number = std::stod(out.str);
        require(std::isfinite(out.number));
        return out;
    }
    Json parse() {
        Json v = value();
        space();
        require(pos == text.size());
        return v;
    }
};
inline std::string quote(const std::string &str) {
    std::string result = "\"";
    const char *hex = "0123456789abcdef";
    for (size_t i = 0; i < str.size(); ++i) {
        unsigned char c = str[i];
        // Python JSON 允许转义的单独 UTF-16 代理项；响应继续使用转义表示。
        if (c == 0xed && i + 2 < str.size() && (uint8_t(str[i + 1]) & 0xe0) == 0xa0) {
            unsigned u = ((c & 15) << 12) | ((uint8_t(str[i + 1]) & 63) << 6) | (uint8_t(str[i + 2]) & 63);
            result += "\\u";
            for (int shift = 12; shift >= 0; shift -= 4) result += hex[(u >> shift) & 15];
            i += 2;
            continue;
        }
        if (c == '"' || c == '\\') {
            result += '\\';
            result += char(c);
        } else if (c < 32) {
            result += "\\u00";
            result += hex[c >> 4];
            result += hex[c & 15];
        } else result += char(c);
    }
    return result + '"';
}
inline std::string dump(const Json &value) {
    switch (value.kind) {
    case Json::Null:
        return "null";
    case Json::Bool:
        return value.number ? "true" : "false";
    case Json::Number:
        return value.str;
    case Json::String:
        return quote(value.str);
    case Json::Array: {
        std::string out = "[";
        for (auto &v : value.array) {
            if (out.size() > 1) out += ',';
            out += dump(v);
        }
        return out + "]";
    }
    case Json::Object: {
        std::string out = "{";
        for (auto &p : value.object) {
            if (out.size() > 1) out += ',';
            out += quote(p.first) + ":" + dump(p.second);
        }
        return out + "}";
    }
    }
    throw std::runtime_error("invalid");
}
inline std::string readFile(const std::string &file) {
    std::ifstream input(file, std::ios::binary);
    require(bool(input));
    input.seekg(0, std::ios::end);
    auto length = input.tellg();
    require(length >= 0 && length <= 512 * 1024 * 1024);
    std::string data(size_t(length), '\0');
    input.seekg(0);
    input.read(data.data(), data.size());
    require(bool(input));
    return data;
}
// 张量采用 float32 存储；图中的整数值仅用于形状、量化字节及 int32 累加。
// 此模型的整数累加不超过 2^24；int64 切片哨兵只用于有界比较，不参与运算。
using Shape = std::vector<int64_t>;
inline size_t count(const Shape &s) { size_t n=1; for(auto d:s){require(d>=0 && d<=8000000);require(!d || n<=64000000/size_t(d));n*=size_t(d);} return n; }
struct Tensor {
    Shape shape; int type=1; std::shared_ptr<std::vector<float>> data;
    Tensor() = default;
    explicit Tensor(Shape s, int t=1):shape(std::move(s)),type(t),data(std::make_shared<std::vector<float>>(count(shape),0.f)){}
    size_t size() const { return data ? data->size():0; }
    float *p() { return data->data(); } const float *p() const { return data->data(); }
    float &operator[](size_t i) { return data->at(i); } float operator[](size_t i) const { return data->at(i); }
};
using Values=std::unordered_map<std::string,Tensor>;
inline Shape ints(const Json &j){Shape s;for(const auto &v:j.array)s.push_back(v.i());return s;}
inline Shape ints(const Tensor &t){Shape s;for(float v:*t.data){require(std::isfinite(v)&&v>=-8000000&&v<=8000000);s.push_back(int64_t(v));}return s;}
inline int attr(const Json &a,const std::string &name,int def=0){return a[name].kind==Json::Null?def:int(a[name].i());}
inline int axisOf(int axis,size_t rank){if(axis<0)axis+=int(rank);require(axis>=0&&size_t(axis)<rank);return axis;}
inline Shape strides(const Shape &s){Shape r(s.size(),1);for(int i=int(s.size())-2;i>=0;--i)r[i]=r[i+1]*s[i+1];return r;}
inline Tensor transpose(const Tensor &x,const Shape &perm){
    Shape effectiveIn,effectiveOut;for(size_t j=0;j<x.shape.size();++j)if(x.shape[j]!=1)effectiveIn.push_back(j);for(auto p:perm)if(x.shape.at(p)!=1)effectiveOut.push_back(p);
    if(effectiveIn==effectiveOut){Tensor y=x;Shape out;for(auto p:perm)out.push_back(x.shape.at(p));y.shape=out;return y;}
    if(effectiveIn.size()==2&&effectiveOut.size()==2&&effectiveIn[0]==effectiveOut[1]&&effectiveIn[1]==effectiveOut[0]){Shape out;for(auto p:perm)out.push_back(x.shape.at(p));Tensor y(out,x.type);size_t rows=x.shape[effectiveIn[0]],cols=x.shape[effectiveIn[1]];for(size_t i=0;i<rows;i+=32)for(size_t j=0;j<cols;j+=32)for(size_t r=i;r<std::min(i+32,rows);++r)for(size_t c=j;c<std::min(j+32,cols);++c)y.p()[c*rows+r]=x.p()[r*cols+c];return y;}
    Shape s;for(auto p:perm)s.push_back(x.shape.at(p));Tensor y(s,x.type);auto is=strides(x.shape),os=strides(s);for(size_t j=0;j<y.size();++j){size_t src=0;for(size_t k=0;k<s.size();++k)src+=(j/os[k]%s[k])*is[perm[k]];y[j]=x[src];}return y;}
// 显式四路浮点抽象，ARM64 与 SSE2 使用相同累加顺序，不依赖第三方 SIMD 封装。
#if defined(__SSE2__)
using V4=__m128;
inline V4 vload(const float*p){return _mm_loadu_ps(p);} inline void vstore(float*p,V4 v){_mm_storeu_ps(p,v);}
inline V4 vset(float x){return _mm_set1_ps(x);} inline V4 vadd(V4 a,V4 b){return _mm_add_ps(a,b);} inline V4 vmul(V4 a,V4 b){return _mm_mul_ps(a,b);}
#elif defined(__aarch64__)
using V4=float32x4_t;
inline V4 vload(const float*p){return vld1q_f32(p);} inline void vstore(float*p,V4 v){vst1q_f32(p,v);}
inline V4 vset(float x){return vdupq_n_f32(x);} inline V4 vadd(V4 a,V4 b){return vaddq_f32(a,b);} inline V4 vmul(V4 a,V4 b){return vmulq_f32(a,b);}
#else
struct V4{float v[4];};
inline V4 vload(const float*p){return {{p[0],p[1],p[2],p[3]}};} inline void vstore(float*p,V4 a){std::copy_n(a.v,4,p);}
inline V4 vset(float x){return {{x,x,x,x}};} inline V4 vadd(V4 a,V4 b){for(int i=0;i<4;++i)a.v[i]+=b.v[i];return a;} inline V4 vmul(V4 a,V4 b){for(int i=0;i<4;++i)a.v[i]*=b.v[i];return a;}
#endif
// 四行×四列微内核：B 在 load 时转为 K×N；每次加载权重服务四行。
inline void gemm(const float *a,const float *b,float *out,int m,int k,int n){
    int row=0;
    for(;row+4<=m;row+=4){int col=0;for(;col+4<=n;col+=4){V4 s0=vset(0),s1=s0,s2=s0,s3=s0;for(int j=0;j<k;++j){auto w=vload(b+j*n+col);s0=vadd(s0,vmul(vset(a[row*k+j]),w));s1=vadd(s1,vmul(vset(a[(row+1)*k+j]),w));s2=vadd(s2,vmul(vset(a[(row+2)*k+j]),w));s3=vadd(s3,vmul(vset(a[(row+3)*k+j]),w));}vstore(out+row*n+col,s0);vstore(out+(row+1)*n+col,s1);vstore(out+(row+2)*n+col,s2);vstore(out+(row+3)*n+col,s3);}for(;col<n;++col)for(int r=0;r<4;++r){float s=0;for(int j=0;j<k;++j)s+=a[(row+r)*k+j]*b[j*n+col];out[(row+r)*n+col]=s;}}
    for(;row<m;++row){int col=0;for(;col+4<=n;col+=4){V4 s=vset(0);for(int j=0;j<k;++j)s=vadd(s,vmul(vset(a[row*k+j]),vload(b+j*n+col)));vstore(out+row*n+col,s);}for(;col<n;++col){float s=0;for(int j=0;j<k;++j)s+=a[row*k+j]*b[j*n+col];out[row*n+col]=s;}}
}
struct Quantized{std::vector<uint8_t> data;float scale;int zero;};
inline Quantized quantize(const float*p,size_t n){require(n>0);float lo=0,hi=0;for(size_t i=0;i<n;++i){require(std::isfinite(p[i]));lo=std::min(lo,p[i]);hi=std::max(hi,p[i]);}float s=hi!=lo?(hi-lo)/255.f:1.f;require(s>0&&std::isfinite(s));int z=int(std::clamp(std::nearbyint(-lo/s),0.f,255.f));Quantized q{{},s,z};q.data.resize(n);for(size_t i=0;i<n;++i)q.data[i]=uint8_t(std::clamp(std::nearbyint(p[i]/s)+float(z),0.f,255.f));return q;}
struct QMatrix{
    int k=0,n=0;std::vector<int8_t>w;std::vector<int32_t>sums;
    QMatrix()=default;
    QMatrix(const float*p,int rows,int cols,bool unsignedB=false):k(rows),n(cols),w(k*n),sums(n,0){for(int c=0;c<n;++c)for(int j=0;j<k;++j){int v=int(p[j*n+c])-(unsignedB?128:0);require(v>=-128&&v<=127);w[c*k+j]=int8_t(v);sums[c]+=v;}}
    void multiply(const uint8_t*a,int m,int az,int bz,bool sat,std::vector<int32_t>&out)const{
        out.resize(size_t(m)*n);
        for(int row=0;row<m;++row){const uint8_t*x=a+row*k;int sum=0;for(int j=0;j<k;++j)sum+=x[j];int bias=-sum*bz+k*az*bz;
            for(int c=0;c<n;c+=4){int nc=std::min(4,n-c);int32_t val[4]={0,0,0,0};int j=0;
#if defined(__SSSE3__)
                __m128i acc[4]={_mm_setzero_si128(),_mm_setzero_si128(),_mm_setzero_si128(),_mm_setzero_si128()};const auto ones=_mm_set1_epi16(1),mask=_mm_set1_epi8(127);
                for(;j+16<=k;j+=16){auto vx=_mm_loadu_si128(reinterpret_cast<const __m128i*>(x+j));for(int q=0;q<nc;++q){auto vw=_mm_loadu_si128(reinterpret_cast<const __m128i*>(w.data()+(c+q)*k+j));auto pair=_mm_maddubs_epi16(vx,vw);if(!sat){auto low=_mm_maddubs_epi16(_mm_and_si128(vx,mask),vw);auto high=_mm_maddubs_epi16(_mm_andnot_si128(mask,vx),vw);acc[q]=_mm_add_epi32(acc[q],_mm_add_epi32(_mm_madd_epi16(low,ones),_mm_madd_epi16(high,ones)));}else acc[q]=_mm_add_epi32(acc[q],_mm_madd_epi16(pair,ones));}}
                for(int q=0;q<nc;++q){alignas(16) int32_t v[4];_mm_storeu_si128(reinterpret_cast<__m128i*>(v),acc[q]);val[q]=v[0]+v[1]+v[2]+v[3];}
#elif defined(__aarch64__)
                int32x4_t acc[4]={vdupq_n_s32(0),vdupq_n_s32(0),vdupq_n_s32(0),vdupq_n_s32(0)};
                for(;j+16<=k;j+=16){uint8x16_t vx=vld1q_u8(x+j);for(int q=0;q<nc;++q){auto vw=vld1q_s8(w.data()+(c+q)*k+j);auto lo=vmulq_s16(vreinterpretq_s16_u16(vmovl_u8(vget_low_u8(vx))),vmovl_s8(vget_low_s8(vw)));auto hi=vmulq_s16(vreinterpretq_s16_u16(vmovl_u8(vget_high_u8(vx))),vmovl_s8(vget_high_s8(vw)));auto pl=vpaddlq_s16(lo),ph=vpaddlq_s16(hi);if(sat){pl=vminq_s32(vdupq_n_s32(32767),vmaxq_s32(vdupq_n_s32(-32768),pl));ph=vminq_s32(vdupq_n_s32(32767),vmaxq_s32(vdupq_n_s32(-32768),ph));}acc[q]=vaddq_s32(acc[q],vaddq_s32(pl,ph));}}
                for(int q=0;q<nc;++q)val[q]=vaddvq_s32(acc[q]);
#endif
                for(;j+1<k;j+=2)for(int q=0;q<nc;++q){int v=int(x[j])*w[(c+q)*k+j]+int(x[j+1])*w[(c+q)*k+j+1];val[q]+=sat?std::clamp(v,-32768,32767):v;}
                if(j<k)for(int q=0;q<nc;++q)val[q]+=int(x[j])*w[(c+q)*k+j];
                for(int q=0;q<nc;++q)out[row*n+c+q]=val[q]-az*sums[c+q]+bias;
            }
        }
    }
};
// 有理式系数为 Eigen/MLAS 的公开近似；独立计算不包含 ORT 调度或运行时。
// 参考：https://github.com/microsoft/onnxruntime/tree/v1.23.2/onnxruntime/core/mlas/lib
inline float sigmoid(float x){x=std::clamp(x,-18.f,18.f);float z=x*x;float p=((((4.37031012579801e-11f*z+1.15627324459942e-7f)*z+6.08574864600143e-5f)*z+8.51377133304701e-3f)*z+2.48287947061529e-1f)*x;float q=(((((6.10247389755681e-13f*z+5.76102136993427e-9f)*z+6.29106785017040e-6f)*z+1.70198817374094e-3f)*z+1.16817656904453e-1f)*z+9.93151921023180e-1f);return std::clamp(p/q+.5f,0.f,1.f);}
inline float tanhApprox(float x){x=std::clamp(x,-9.f,9.f);float z=x*x;float p=((((((-2.76076847742355e-16f*z+2.00018790482477e-13f)*z-8.60467152213735e-11f)*z+5.12229709037114e-8f)*z+1.48572235717979e-5f)*z+6.37261928875436e-4f)*z+4.89352455891786e-3f)*x;float q=((1.19825839466702e-6f*z+1.18534705686654e-4f)*z+2.26843463243900e-3f)*z+4.89352518554385e-3f;return p/q;}
enum class Op{Identity,Cast,Shape,Gather,Transpose,Reshape,Squeeze,Unsqueeze,Concat,Split,Slice,Pad,ConstantOfShape,Add,Sub,Mul,Div,Less,Equal,Sigmoid,Tanh,Relu,LeakyRelu,Abs,Exp,Round,Clip,CumSum,ReduceMax,ReduceSum,Range,Tile,If,Conv,ConvTranspose,MatMul,MatMulInteger,DynamicQuantizeLinear,DynamicQuantizeLSTM,GRU};
struct ConvPhase{std::vector<int>kernel;std::vector<float>weights;};
struct Node{Json desc;Op op;std::vector<ConvPhase>convPhases;std::vector<QMatrix> qw,qr;std::vector<float> packed,recurrent;};
struct Graph{Json config;Values constants;std::vector<Node> nodes;std::unordered_map<std::string,int> last;std::vector<std::vector<std::string>>release;};
class Runtime{
    std::vector<Tensor> tensors;
    std::vector<float> convolutionCol,convolutionOut;
    static const Tensor &input(const Node &n,const Values &v,size_t i=0){return v.at(n.desc["inputs"][i].s());}
    static Tensor scalar(float x,int type=1){Tensor t({},type);t[0]=x;return t;}
    static Shape broadcast(const Shape&a,const Shape&b){Shape s(std::max(a.size(),b.size()),1);for(size_t j=0;j<s.size();++j){int ia=int(j)-int(s.size()-a.size()),ib=int(j)-int(s.size()-b.size());int64_t da=ia>=0?a[ia]:1,db=ib>=0?b[ib]:1;require(da==db||da==1||db==1);s[j]=da==1?db:da;}return s;}
    static float binaryValue(Op op,float a,float b){switch(op){case Op::Add:return a+b;case Op::Sub:return a-b;case Op::Mul:return a*b;case Op::Div:return a/b;case Op::Less:return a<b;case Op::Equal:return a==b;default:throw std::runtime_error("binary");}}
    template<Op op> static Tensor binary(const Tensor&a,const Tensor&b){Shape s=broadcast(a.shape,b.shape);Tensor y(s,(op==Op::Less||op==Op::Equal)?9:a.type);if(a.shape==b.shape||a.size()==1||b.size()==1){for(size_t i=0;i<y.size();++i)y.p()[i]=binaryValue(op,a.p()[a.size()==1?0:i],b.p()[b.size()==1?0:i]);return y;}if(a.shape==s&&b.shape.size()==2&&b.shape[1]==1&&a.shape.size()==3&&b.shape[0]==a.shape[1]){size_t width=a.shape[2];for(size_t c=0;c<size_t(a.shape[1]);++c)for(size_t t=0;t<width;++t)y.p()[c*width+t]=binaryValue(op,a.p()[c*width+t],b[c]);return y;}auto sa=strides(a.shape),sb=strides(b.shape),so=strides(s);for(size_t i=0;i<y.size();++i){size_t ai=0,bi=0;for(size_t j=0;j<s.size();++j){int aj=int(j)-int(s.size()-a.shape.size()),bj=int(j)-int(s.size()-b.shape.size());size_t coord=i/so[j]%s[j];if(aj>=0&&a.shape[aj]!=1)ai+=coord*sa[aj];if(bj>=0&&b.shape[bj]!=1)bi+=coord*sb[bj];}y[i]=binaryValue(op,a[ai],b[bi]);}return y;}
    static Tensor slice(const Tensor&a,const Tensor&starts,const Tensor&ends,const Tensor*axes,const Tensor*steps){Shape s=a.shape,begin(s.size(),0),step(s.size(),1);for(size_t j=0;j<starts.size();++j){int ax=axisOf(axes?int((*axes)[j]):int(j),s.size());int64_t dim=a.shape[ax];int64_t st=steps?int64_t((*steps)[j]):1;require(st!=0);double b=starts[j],e=ends[j];if(b<0)b+=dim;if(e<0)e+=dim;b=std::clamp(b,st>0?0.0:-1.0,double(st>0?dim:dim-1));e=std::clamp(e,st>0?0.0:-1.0,double(st>0?dim:dim-1));begin[ax]=int64_t(b);step[ax]=st;s[ax]=std::max<int64_t>(0,(int64_t(e)-int64_t(b)+(st>0?st-1:st+1))/st);}Tensor y(s,a.type);auto si=strides(a.shape),so=strides(s);for(size_t j=0;j<y.size();++j){size_t src=0;for(size_t k=0;k<s.size();++k)src+=(begin[k]+int64_t(j/so[k]%s[k])*step[k])*si[k];y[j]=a[src];}return y;}
    static Tensor concat(const std::vector<Tensor>&xs,int axis){require(!xs.empty());Shape s=xs[0].shape;axis=axisOf(axis,s.size());s[axis]=0;size_t inner=1,outer=1;for(size_t i=axis+1;i<s.size();++i)inner*=s[i];for(int i=0;i<axis;++i)outer*=s[i];for(const auto&x:xs){require(x.shape.size()==s.size());s[axis]+=x.shape[axis];}Tensor y(s,xs[0].type);size_t offset=0;for(size_t o=0;o<outer;++o)for(const auto&x:xs){size_t width=x.shape[axis]*inner;std::copy_n(x.p()+o*width,width,y.p()+offset);offset+=width;}return y;}
    static std::vector<float> packTranspose(const Tensor&w,int rows,int cols){std::vector<float>p(size_t(rows)*cols);for(int i=0;i<rows;++i)for(int j=0;j<cols;++j)p[i*cols+j]=w[j*rows+i];return p;}
    void prepare(Node &n,const Values&c){const auto&d=n.desc;auto get=[&](int i)->const Tensor&{return c.at(d["inputs"][i].s());};
        if(n.op==Op::DynamicQuantizeLSTM){auto&w=get(1);auto&r=get(2);int dirs=w.shape[0],k=w.shape[1],cols=w.shape[2];for(int dir=0;dir<dirs;++dir){n.qw.emplace_back(w.p()+dir*k*cols,k,cols);n.qr.emplace_back(r.p()+dir*r.shape[1]*cols,r.shape[1],cols);}}
        if(n.op==Op::MatMulInteger&&c.count(d["inputs"][1].s())){auto&w=get(1);n.qw.emplace_back(w.p(),w.shape[0],w.shape[1],w.type==2);}
        if(n.op==Op::MatMul){auto&w=get(1);n.packed=*w.data;}
        if(n.op==Op::GRU){int h=attr(d["attrs"],"hidden_size"),k=get(1).shape[2];n.packed=packTranspose(get(1),k,3*h);n.recurrent=packTranspose(get(2),h,3*h);}
        if(n.op==Op::Conv){auto&w=get(1);if(w.shape.size()==3){int k=w.shape[1]*w.shape[2],co=w.shape[0];n.packed=packTranspose(w,k,co);}}
        if(n.op==Op::ConvTranspose){auto&w=get(1);auto&at=d["attrs"];int groups=attr(at,"group",1),ci=w.shape[0],cig=ci/groups,cog=w.shape[1],kernel=w.shape[2],stride=at["strides"][0].i(),dil=at["dilations"][0].i(),left=at["pads"][0].i();for(int group=0;group<groups;++group)for(int phase=0;phase<stride;++phase){ConvPhase plan;for(int q=0;q<kernel;++q)if((phase+left-q*dil)%stride==0)plan.kernel.push_back(q);plan.weights.resize(size_t(cig)*plan.kernel.size()*cog);for(int c=0;c<cig;++c)for(size_t j=0;j<plan.kernel.size();++j)for(int o=0;o<cog;++o)plan.weights[(c*plan.kernel.size()+j)*cog+o]=w[(group*cig+c)*cog*kernel+o*kernel+plan.kernel[j]];n.convPhases.push_back(std::move(plan));}}
    }
    std::vector<Tensor> lstm(const Node&n,const Values&v){auto &a=input(n,v),&w=input(n,v,1),&b=input(n,v,3),&ws=input(n,v,8),&wz=input(n,v,9),&rs=input(n,v,10),&rz=input(n,v,11);int t=a.shape[0],k=a.shape[2],h=attr(n.desc["attrs"],"hidden_size"),dirs=w.shape[0],cols=4*h;require(a.shape[1]==1&&int(n.qw.size())==dirs&&k==n.qw[0].k);Tensor y({t,dirs,1,h}),yh({dirs,1,h}),yc({dirs,1,h});if(t==0)return {y,input(n,v,5),input(n,v,6)};auto q=quantize(a.p(),a.size());std::vector<int32_t>proj,rec;std::vector<float>hidden(h),cell(h),g(cols);auto scale=[&](const Tensor&s,int dir,int col){int per=int(s.size())/dirs;require(per==1||per==cols);return s[dir*per+(per==1?0:col)];};
        for(int dir=0;dir<dirs;++dir){bool sat=winSaturate&&dirs==2;n.qw[dir].multiply(q.data.data(),t,q.zero,int(wz[dir]),sat,proj);std::copy_n(input(n,v,5).p()+dir*h,h,hidden.data());std::copy_n(input(n,v,6).p()+dir*h,h,cell.data());for(int time=0;time<t;++time){int at=dir==1?t-1-time:time;auto qh=quantize(hidden.data(),h);n.qr[dir].multiply(qh.data.data(),1,qh.zero,int(rz[dir]),sat,rec);for(int j=0;j<cols;++j){float p=float(proj[at*cols+j])*(q.scale*scale(ws,dir,j));float r=float(rec[j])*(qh.scale*scale(rs,dir,j));g[j]=(p+r)+(b[dir*2*cols+j]+b[dir*2*cols+cols+j]);}for(int j=0;j<h;++j){float fc=sigmoid(g[2*h+j])*cell[j],ig=sigmoid(g[j])*tanhApprox(g[3*h+j]);cell[j]=fc+ig;hidden[j]=sigmoid(g[h+j])*tanhApprox(cell[j]);y[(at*dirs+dir)*h+j]=hidden[j];}}std::copy_n(hidden.data(),h,yh.p()+dir*h);std::copy_n(cell.data(),h,yc.p()+dir*h);}return {y,yh,yc};
    }
    std::vector<Tensor> gru(const Node&n,const Values&v){auto&a=input(n,v),&b=input(n,v,3);int t=a.shape[0],h=attr(n.desc["attrs"],"hidden_size"),k=a.shape[2];require(a.shape[1]==1&&attr(n.desc["attrs"],"linear_before_reset")==1);Tensor y({t,1,1,h}),last({1,1,h});std::copy_n(input(n,v,5).p(),h,last.p());std::vector<float>proj(size_t(t)*3*h),rec(3*h),next(h);gemm(a.p(),n.packed.data(),proj.data(),t,k,3*h);for(int time=0;time<t;++time){gemm(last.p(),n.recurrent.data(),rec.data(),1,h,3*h);for(int j=0;j<h;++j){const float*p=proj.data()+time*3*h;float z=sigmoid((p[j]+b[j])+ (rec[j]+b[3*h+j]));float r=sigmoid((p[h+j]+b[h+j])+(rec[h+j]+b[4*h+j]));float value=tanhApprox((p[2*h+j]+b[2*h+j])+r*(rec[2*h+j]+b[5*h+j]));next[j]=(1.f-z)*value+z*last[j];y[time*h+j]=next[j];}std::copy(next.begin(),next.end(),last.p());}return {y,last};}
    Tensor convolution(const Node&n,const Values&v,bool tr){auto&a=input(n,v),&w=input(n,v,1);const auto&at=n.desc["attrs"];const Tensor*b=n.desc["inputs"].array.size()>2?&input(n,v,2):nullptr;int groups=attr(at,"group",1);Shape pads=ints(at["pads"]),dils=ints(at["dilations"]),sts=ints(at["strides"]);
        // 编码器平滑器是唯一二维卷积，其余全部为分组一维卷积。
        if(a.shape.size()==4){require(!tr&&a.shape[1]==1&&w.shape==Shape({1,1,3,1}));int t=a.shape[2],width=a.shape[3];Tensor y(a.shape);for(int i=0;i<t;++i)for(int j=0;j<width;++j){float sum=0;for(int q=0;q<3;++q)if(i+q-1>=0&&i+q-1<t)sum+=a[(i+q-1)*width+j]*w[q];y[i*width+j]=sum;}return y;}
        require(a.shape.size()==3&&a.shape[0]==1&&w.shape.size()==3);int ci=a.shape[1],ti=a.shape[2],co=tr?w.shape[1]*groups:w.shape[0],kernel=w.shape[2],stride=sts.empty()?1:sts[0],dil=dils.empty()?1:dils[0],left=pads.empty()?0:pads[0],right=pads.empty()?0:pads[1],extra=tr&&at["output_padding"].array.size()?at["output_padding"][0].i():0;require(ci%groups==0&&co%groups==0);int to=tr?(ti-1)*stride-left-right+dil*(kernel-1)+1+extra:(ti+left+right-dil*(kernel-1)-1)/stride+1;Tensor y({1,co,std::max(0,to)});if(to<=0)return y;int cig=ci/groups,cog=co/groups;
        // 一维正向卷积直接沿时间轴 SIMD；PQMF 不生成巨大的 im2col 数组。
        if(!tr&&stride==1){
            Tensor padded;const float*x=a.p();int tw=ti;
            if(left||right){tw=ti+left+right;padded=Tensor({1,ci,tw});for(int c=0;c<ci;++c)std::copy_n(a.p()+c*ti,ti,padded.p()+c*tw+left);x=padded.p();}
            for(int group=0;group<groups;++group)for(int oc=0;oc<cog;oc+=4){int nc=std::min(4,cog-oc),base=group*cog+oc;int time=0;
                if(nc==4)for(;time+8<=to;time+=8){V4 a0=vset(0),a1=a0,a2=a0,a3=a0,b0=a0,b1=a0,b2=a0,b3=a0;for(int c=0;c<cig;++c)for(int q=0;q<kernel;++q){const float*px=x+(group*cig+c)*tw+time+q*dil;V4 lo=vload(px),hi=vload(px+4);const float*pw=n.packed.data()+(c*kernel+q)*co+base;V4 w0=vset(pw[0]),w1=vset(pw[1]),w2=vset(pw[2]),w3=vset(pw[3]);a0=vadd(a0,vmul(lo,w0));a1=vadd(a1,vmul(lo,w1));a2=vadd(a2,vmul(lo,w2));a3=vadd(a3,vmul(lo,w3));b0=vadd(b0,vmul(hi,w0));b1=vadd(b1,vmul(hi,w1));b2=vadd(b2,vmul(hi,w2));b3=vadd(b3,vmul(hi,w3));}V4 z0=vset(b?(*b)[base]:0),z1=vset(b?(*b)[base+1]:0),z2=vset(b?(*b)[base+2]:0),z3=vset(b?(*b)[base+3]:0);vstore(y.p()+base*to+time,vadd(a0,z0));vstore(y.p()+(base+1)*to+time,vadd(a1,z1));vstore(y.p()+(base+2)*to+time,vadd(a2,z2));vstore(y.p()+(base+3)*to+time,vadd(a3,z3));vstore(y.p()+base*to+time+4,vadd(b0,z0));vstore(y.p()+(base+1)*to+time+4,vadd(b1,z1));vstore(y.p()+(base+2)*to+time+4,vadd(b2,z2));vstore(y.p()+(base+3)*to+time+4,vadd(b3,z3));}
                for(;time+4<=to;time+=4){V4 accum[4]={vset(0),vset(0),vset(0),vset(0)};for(int c=0;c<cig;++c)for(int q=0;q<kernel;++q){auto vx=vload(x+(group*cig+c)*tw+time+q*dil);const float*pw=n.packed.data()+(c*kernel+q)*co+base;for(int o=0;o<nc;++o)accum[o]=vadd(accum[o],vmul(vx,vset(pw[o])));}for(int o=0;o<nc;++o)vstore(y.p()+(base+o)*to+time,vadd(accum[o],vset(b?(*b)[base+o]:0.f)));}
                for(;time<to;++time)for(int o=0;o<nc;++o){float sum=0;for(int c=0;c<cig;++c)for(int q=0;q<kernel;++q)sum+=x[(group*cig+c)*tw+time+q*dil]*n.packed[(c*kernel+q)*co+base+o];y[(base+o)*to+time]=sum+(b?(*b)[base+o]:0.f);}
            }return y;
        }
        for(int group=0;group<groups;++group){int phases=tr?stride:1;for(int phase=0;phase<phases;++phase){int rows=(to-phase+phases-1)/phases;if(rows<=0)continue;std::vector<int>fallback;if(!tr)for(int q=0;q<kernel;++q)fallback.push_back(q);const auto&ks=tr?n.convPhases.at(group*stride+phase).kernel:fallback;int k=cig*int(ks.size());if(k==0)continue;convolutionCol.resize(size_t(rows)*k);convolutionOut.resize(size_t(rows)*cog);auto&col=convolutionCol;auto&result=convolutionOut;std::vector<float>fallbackWeights;if(!tr)fallbackWeights.resize(size_t(k)*cog);for(int c=0;c<cig;++c)for(size_t q=0;q<ks.size();++q){int ix=c*ks.size()+q,kk=ks[q];for(int o=0;o<cog;++o){size_t wi=tr?size_t(group*cig+c)*cog*kernel+o*kernel+kk:size_t(group*cog+o)*cig*kernel+c*kernel+kk;if(!tr)fallbackWeights[ix*cog+o]=w[wi];}for(int t=0;t<rows;++t){int pos=tr?(t*stride+phase+left-kk*dil)/stride:t*stride-left+kk*dil;col[t*k+ix]=(pos>=0&&pos<ti)?a[(group*cig+c)*ti+pos]:0.f;}}gemm(col.data(),tr?n.convPhases.at(group*stride+phase).weights.data():fallbackWeights.data(),result.data(),rows,k,cog);for(int o=0;o<cog;++o)for(int t=0;t<rows;++t)y[(group*cog+o)*to+t*phases+phase]=result[t*cog+o]+(b?(*b)[group*cog+o]:0.f);}}
        return y;
    }
    template<Op op>static Tensor unary(const Tensor&a,float alpha,float low,float high){Tensor y(a.shape,a.type);const float*src=a.p();float*dst=y.p();for(size_t i=0;i<y.size();++i){float x=src[i];if constexpr(op==Op::Sigmoid)x=sigmoid(x);if constexpr(op==Op::Tanh)x=tanhApprox(x);if constexpr(op==Op::Relu)x=std::max(0.f,x);if constexpr(op==Op::LeakyRelu)x=x>=0?x:x*alpha;if constexpr(op==Op::Abs)x=std::abs(x);if constexpr(op==Op::Exp)x=std::exp(x);if constexpr(op==Op::Round)x=std::nearbyint(x);if constexpr(op==Op::Clip)x=std::clamp(x,low,high);dst[i]=x;}return y;}
    std::vector<Tensor> execute(const Node&n,const Values&v){const auto&d=n.desc;const auto&at=d["attrs"];auto get=[&](size_t i=0)->const Tensor&{return input(n,v,i);};auto optional=[&](size_t i)->const Tensor*{return i<d["inputs"].array.size()&&!d["inputs"][i].s().empty()?&get(i):nullptr;};
        switch(n.op){
        case Op::Identity:return {get()};
        case Op::Cast:{const auto&a=get();int to=attr(at,"to");if(to==a.type)return {a};Tensor y(a.shape,to);for(size_t i=0;i<y.size();++i)y.p()[i]=to==1?a.p()[i]:std::trunc(a.p()[i]);return {y};}
        case Op::Shape:{Tensor y({int64_t(get().shape.size())},7);for(size_t i=0;i<y.size();++i)y[i]=get().shape[i];return {y};}
        case Op::Gather:{auto&a=get(),&idx=get(1);int axis=axisOf(attr(at,"axis"),a.shape.size());Shape s(a.shape.begin(),a.shape.begin()+axis);s.insert(s.end(),idx.shape.begin(),idx.shape.end());s.insert(s.end(),a.shape.begin()+axis+1,a.shape.end());Tensor y(s,a.type);size_t inner=1,outer=1;for(size_t j=axis+1;j<a.shape.size();++j)inner*=a.shape[j];for(int j=0;j<axis;++j)outer*=a.shape[j];for(size_t o=0;o<outer;++o)for(size_t i=0;i<idx.size();++i){int64_t j=int64_t(idx[i]);if(j<0)j+=a.shape[axis];require(j>=0&&j<a.shape[axis]);std::copy_n(a.p()+(o*a.shape[axis]+j)*inner,inner,y.p()+(o*idx.size()+i)*inner);}return {y};}
        case Op::Transpose:{Shape perm=ints(at["perm"]);if(perm.empty())for(int i=int(get().shape.size())-1;i>=0;--i)perm.push_back(i);return {transpose(get(),perm)};}
        case Op::Reshape:{Tensor y=get();Shape s=ints(get(1));int missing=-1;int64_t known=1;for(size_t i=0;i<s.size();++i){if(s[i]==0)s[i]=y.shape.at(i);if(s[i]==-1){require(missing<0);missing=i;}else{require(s[i]>=0);known*=s[i];}}if(missing>=0){require(known>0&&y.size()%known==0);s[missing]=y.size()/known;}require(count(s)==y.size());y.shape=s;return {y};}
        case Op::Unsqueeze:case Op::Squeeze:{Tensor y=get();Shape axes=at["axes"].kind==Json::Array?ints(at["axes"]):(optional(1)?ints(get(1)):Shape{});if(n.op==Op::Unsqueeze){size_t rank=y.shape.size()+axes.size();Shape s(rank,1);std::vector<bool>used(rank);for(auto ax:axes)used[axisOf(ax,rank)]=true;size_t src=0;for(size_t j=0;j<rank;++j)if(!used[j])s[j]=y.shape.at(src++);y.shape=s;}else{Shape s;for(size_t i=0;i<y.shape.size();++i){bool remove=axes.empty()?y.shape[i]==1:std::any_of(axes.begin(),axes.end(),[&](int64_t ax){return axisOf(ax,y.shape.size())==int(i);});if(remove)require(y.shape[i]==1);else s.push_back(y.shape[i]);}y.shape=s;}return {y};}
        case Op::Concat:{std::vector<Tensor>xs;for(const auto&name:d["inputs"].array)xs.push_back(v.at(name.s()));return {concat(xs,attr(at,"axis"))};}
        case Op::Split:{auto&a=get();int axis=axisOf(attr(at,"axis"),a.shape.size());Shape widths=ints(at["split"]);if(widths.empty())widths=Shape(d["outputs"].array.size(),a.shape[axis]/d["outputs"].array.size());size_t inner=1,outer=1;for(size_t i=axis+1;i<a.shape.size();++i)inner*=a.shape[i];for(int i=0;i<axis;++i)outer*=a.shape[i];std::vector<Tensor>ys;int offset=0;for(auto width:widths){Shape shape=a.shape;shape[axis]=width;Tensor y(shape,a.type);for(size_t o=0;o<outer;++o)std::copy_n(a.p()+(o*a.shape[axis]+offset)*inner,width*inner,y.p()+o*width*inner);ys.push_back(std::move(y));offset+=width;}require(offset==a.shape[axis]);return ys;}
        case Op::Slice:return {slice(get(),get(1),get(2),optional(3),optional(4))};
        case Op::Pad:{auto&a=get();Shape pads=ints(get(1)),s=a.shape;require(pads.size()==2*s.size());for(size_t j=0;j<s.size();++j)s[j]+=pads[j]+pads[j+s.size()];Tensor y(s,a.type);auto si=strides(a.shape),so=strides(s);std::string mode=at["mode"].kind==Json::String?at["mode"].s():"constant";if(s.size()==3&&a.shape[0]==1&&pads[0]==0&&pads[1]==0&&pads[3]==0&&pads[4]==0&&pads[2]>=0&&pads[5]>=0){int width=a.shape[2],target=s[2],left=pads[2];require(width>0);float fill=optional(2)?get(2)[0]:0.f;for(int64_t c=0;c<a.shape[1];++c){float*dst=y.p()+c*target;const float*src=a.p()+c*width;std::copy_n(src,width,dst+left);auto edge=[&](int p){if(mode=="constant")return fill;if(mode=="edge")return src[std::clamp(p,0,width-1)];require(mode=="reflect"&&width>1);int period=2*(width-1);p=(p%period+period)%period;if(p>=width)p=period-p;return src[p];};for(int t=0;t<left;++t)dst[t]=edge(t-left);for(int t=left+width;t<target;++t)dst[t]=edge(t-left);}return {y};}for(size_t i=0;i<y.size();++i){size_t src=0;bool valid=true;for(size_t j=0;j<s.size();++j){int64_t p=int64_t(i/so[j]%s[j])-pads[j],len=a.shape[j];if(p<0||p>=len){if(mode=="constant"){valid=false;break;}if(mode=="edge")p=std::clamp<int64_t>(p,0,len-1);if(mode=="reflect"){require(len>1);int64_t period=2*(len-1);p=(p%period+period)%period;if(p>=len)p=period-p;}}src+=p*si[j];}y[i]=valid?a[src]:(optional(2)?get(2)[0]:0.f);}return {y};}
        case Op::ConstantOfShape:{Tensor y(ints(get()));if(at["value"].kind!=Json::Null){auto&t=tensors.at(at["value"]["tensor"].i());y.type=t.type;std::fill(y.data->begin(),y.data->end(),t[0]);}return {y};}
        case Op::Add:return {binary<Op::Add>(get(),get(1))};
case Op::Sub:return {binary<Op::Sub>(get(),get(1))};
case Op::Mul:return {binary<Op::Mul>(get(),get(1))};
case Op::Div:return {binary<Op::Div>(get(),get(1))};
case Op::Less:return {binary<Op::Less>(get(),get(1))};
case Op::Equal:return {binary<Op::Equal>(get(),get(1))};
        case Op::Sigmoid:return {unary<Op::Sigmoid>(get(),0.f,0.f,0.f)};
        case Op::Tanh:return {unary<Op::Tanh>(get(),0.f,0.f,0.f)};
        case Op::Relu:return {unary<Op::Relu>(get(),0.f,0.f,0.f)};
        case Op::LeakyRelu:return {unary<Op::LeakyRelu>(get(),at["alpha"].kind==Json::Null?.01f:float(at["alpha"].n()),0.f,0.f)};
        case Op::Abs:return {unary<Op::Abs>(get(),0.f,0.f,0.f)};
        case Op::Exp:return {unary<Op::Exp>(get(),0.f,0.f,0.f)};
        case Op::Round:return {unary<Op::Round>(get(),0.f,0.f,0.f)};
        case Op::Clip:return {unary<Op::Clip>(get(),0.f,optional(1)?get(1)[0]:-std::numeric_limits<float>::infinity(),optional(2)?get(2)[0]:std::numeric_limits<float>::infinity())};
        case Op::CumSum:{auto&a=get();int axis=axisOf(int(get(1)[0]),a.shape.size());size_t inner=1,outer=1;for(size_t j=axis+1;j<a.shape.size();++j)inner*=a.shape[j];for(int j=0;j<axis;++j)outer*=a.shape[j];Tensor y(a.shape,a.type);for(size_t o=0;o<outer;++o)for(size_t j=0;j<inner;++j){float sum=0;for(int64_t k=0;k<a.shape[axis];++k){size_t i=(o*a.shape[axis]+k)*inner+j;sum+=a[i];y[i]=sum;}}return {y};}
        case Op::ReduceMax:case Op::ReduceSum:{auto&a=get();Shape axes=ints(at["axes"]),s=a.shape;std::vector<bool>reduce(s.size(),axes.empty());for(auto ax:axes)reduce[axisOf(ax,s.size())]=true;bool keep=attr(at,"keepdims",1);Shape out;for(size_t j=0;j<s.size();++j)if(!reduce[j])out.push_back(s[j]);else if(keep)out.push_back(1);Tensor y(out,a.type);std::fill(y.data->begin(),y.data->end(),n.op==Op::ReduceMax?-std::numeric_limits<float>::infinity():0.f);auto ss=strides(s),os=strides(out);for(size_t i=0;i<a.size();++i){size_t dst=0,k=0;for(size_t j=0;j<s.size();++j){if(!reduce[j])dst+=(i/ss[j]%s[j])*os[k++];else if(keep)++k;}if(n.op==Op::ReduceMax)y[dst]=std::max(y[dst],a[i]);else y[dst]+=a[i];}return {y};}
        case Op::Range:{float start=get()[0],end=get(1)[0],step=get(2)[0];require(step!=0);int64_t len=std::max<int64_t>(0,int64_t(std::ceil((end-start)/step)));Tensor y({len},get().type);for(int64_t j=0;j<len;++j)y[j]=start+float(j)*step;return {y};}
        case Op::Tile:{auto&a=get();Shape rep=ints(get(1)),s=a.shape;require(rep.size()==s.size());for(size_t j=0;j<s.size();++j)s[j]*=rep[j];Tensor y(s,a.type);auto si=strides(a.shape),so=strides(s);for(size_t i=0;i<y.size();++i){size_t src=0;for(size_t j=0;j<s.size();++j)src+=(i/so[j]%s[j]%a.shape[j])*si[j];y[i]=a[src];}return {y};}
        case Op::If:{Graph g=compile(at[get()[0]!=0?"then_branch":"else_branch"]);return run(g,v);}
        case Op::Conv:case Op::ConvTranspose:return {convolution(n,v,n.op==Op::ConvTranspose)};
        case Op::MatMul:{auto&a=get(),&b=get(1);require(b.shape.size()==2&&a.shape.back()==b.shape[0]);Shape s=a.shape;s.back()=b.shape[1];Tensor y(s);gemm(a.p(),n.packed.data(),y.p(),a.size()/a.shape.back(),b.shape[0],b.shape[1]);return {y};}
        case Op::DynamicQuantizeLinear:{auto&a=get();auto q=quantize(a.p(),a.size());Tensor y(a.shape,2);for(size_t i=0;i<y.size();++i)y[i]=q.data[i];return {y,scalar(q.scale),scalar(q.zero,2)};}
        case Op::MatMulInteger:{auto&a=get(),&b=get(1);int k=a.shape.back(),cols=b.shape.back(),rows=a.size()/k;require(b.size()==size_t(k)*cols);Shape s=a.shape;s.back()=cols;Tensor y(s,6);int az=optional(2)?int(get(2)[0]):0,bz=optional(3)?int(get(3)[0]):0;
            if(!n.qw.empty()){std::vector<uint8_t>bytes(a.size());for(size_t i=0;i<a.size();++i)bytes[i]=uint8_t(a[i]);std::vector<int32_t>out;n.qw[0].multiply(bytes.data(),rows,az,bz-(b.type==2?128:0),winSaturate&&b.type==3,out);for(size_t i=0;i<out.size();++i)y[i]=float(out[i]);}
            else{for(int row=0;row<rows;++row)for(int j=0;j<k;++j){int av=int(a[row*k+j])-az;if(av==0)continue;for(int c=0;c<cols;++c)y[row*cols+c]+=float(av*(int(b[j*cols+c])-bz));}}return {y};}
        case Op::DynamicQuantizeLSTM:return lstm(n,v);
        case Op::GRU:return gru(n,v);
        }throw std::runtime_error("unsupported operator");
    }
// CumSum/区间掩码等价于音素帧区间。每个输出帧的平滑权重最多来自三个音素，
    // 直接构造稀疏行后，沿用原图的 float32 动态量化、整数投影和双向位置嵌入。
    // 避免 O(音素数×帧数) 的掩码及转置内存，输出计算量为 O(帧数×256)。
    Tensor lengthRegulate(const Values&v,const Tensor&dur){
        const auto&x=v.at("input.87_quantized");float xs=v.at("input.87_scale")[0];int xz=int(v.at("input.87_zero_point")[0]);const auto&kernel=v.at("smoother.kernel"),&fw=v.at("dec_pos_embedding.fw_pos_embedding.weight"),&bw=v.at("dec_pos_embedding.bw_pos_embedding.weight");
        std::vector<int>phone,forward,backward;size_t total=0;for(float value:*dur.data){require(std::isfinite(value)&&value>=0&&value==std::floor(value)&&value<=maxFrames);total+=size_t(value);require(total<=maxFrames);}phone.reserve(total);forward.reserve(total);backward.reserve(total);
        for(size_t i=0;i<dur.size();++i){int len=int(dur[i]);for(int j=0;j<len;++j){phone.push_back(i);forward.push_back(std::min(j,15));backward.push_back(std::min(len-1-j,15));}}
        struct SparseRow{int index[3]={0,0,0},count=0;float value[3]={0,0,0};};std::vector<SparseRow>rows(total);float high=0;
        for(size_t t=0;t<total;++t){auto&row=rows[t];for(int q=0;q<3;++q){int64_t at=int64_t(t)+q-1;if(at<0||size_t(at)>=total)continue;int id=phone[at],j=0;while(j<row.count&&row.index[j]!=id)++j;if(j==row.count)row.index[row.count++]=id;row.value[j]+=kernel[q];}for(int j=0;j<row.count;++j)high=std::max(high,row.value[j]);}
        float scale=high>0?high/255.f:1.f,combined=scale*xs;Tensor y({1,int64_t(total),256});
        for(size_t t=0;t<total;++t){auto&row=rows[t];int quant[3];for(int j=0;j<row.count;++j)quant[j]=int(std::clamp(std::nearbyint(row.value[j]/scale),0.f,255.f));for(int c=0;c<256;++c){int32_t sum=0;for(int j=0;j<row.count;++j)sum+=quant[j]*(int(x[row.index[j]*256+c])-xz);float positional=fw[forward[t]*256+c]+bw[backward[t]*256+c];y[t*256+c]=float(sum)*combined+positional;}}
        return y;
    }
public:
    bool fuseLengthRegulator=true;
    size_t maxFrames=24000*120/300;
    bool winSaturate=true;
    std::map<std::string,Graph> graphs;
    std::function<void(const std::string&,const Node&,const Values&)> trace;
    const Tensor &weight(size_t i)const{return tensors.at(i);}
    Graph compile(const Json &config){Graph g;g.config=config;for(auto&item:config["constants"].object)g.constants[item.first]=tensors.at(item.second.i());
        const std::map<std::string,Op>ops={
#define AASC_OP(x) {#x,Op::x}
            AASC_OP(Identity),AASC_OP(Cast),AASC_OP(Shape),AASC_OP(Gather),AASC_OP(Transpose),AASC_OP(Reshape),AASC_OP(Squeeze),AASC_OP(Unsqueeze),AASC_OP(Concat),AASC_OP(Split),AASC_OP(Slice),AASC_OP(Pad),AASC_OP(ConstantOfShape),AASC_OP(Add),AASC_OP(Sub),AASC_OP(Mul),AASC_OP(Div),AASC_OP(Less),AASC_OP(Equal),AASC_OP(Sigmoid),AASC_OP(Tanh),AASC_OP(Relu),AASC_OP(LeakyRelu),AASC_OP(Abs),AASC_OP(Exp),AASC_OP(Round),AASC_OP(Clip),AASC_OP(CumSum),AASC_OP(ReduceMax),AASC_OP(ReduceSum),AASC_OP(Range),AASC_OP(Tile),AASC_OP(If),AASC_OP(Conv),AASC_OP(ConvTranspose),AASC_OP(MatMul),AASC_OP(MatMulInteger),AASC_OP(DynamicQuantizeLinear),AASC_OP(DynamicQuantizeLSTM),AASC_OP(GRU)
#undef AASC_OP
        };
        for(const auto&desc:config["nodes"].array){Node n;n.desc=desc;n.op=ops.at(desc["op"].s());prepare(n,g.constants);g.nodes.push_back(std::move(n));}
        std::function<void(const Json&,int)>capture=[&](const Json&desc,int index){for(const auto&key:desc["inputs"].array)if(!key.s().empty())g.last[key.s()]=index;for(const auto&branch:desc["attrs"].object)if(branch.second["nodes"].kind==Json::Array)for(const auto&child:branch.second["nodes"].array)capture(child,index);};
        for(size_t index=0;index<g.nodes.size();++index){const auto&desc=g.nodes[index].desc;for(const auto&out:desc["outputs"].array)g.last.emplace(out.s(),int(index));capture(desc,index);}
        for(const auto&out:config["outputs"].array)g.last[out.s()]=int(g.nodes.size());if(config["outputs"].array.size()==2&&config["outputs"][0].s()=="decoder_inputs")for(const auto&key:{"input.87_quantized","input.87_scale","input.87_zero_point"})g.last[key]=int(g.nodes.size());g.release.resize(g.nodes.size());for(auto&item:g.last)if(item.second<int(g.nodes.size())&&!g.constants.count(item.first))g.release[item.second].push_back(item.first);return g;
    }
    void load(const Json&manifest,const std::string&bytes){require(manifest["version"].i()==1&&manifest["format"].s()=="aasc-pure-cpp17"&&size_t(manifest["weightsBytes"].i())==bytes.size());tensors.clear();graphs.clear();for(auto&desc:manifest["tensors"].array){size_t offset=desc["offset"].i(),length=desc["bytes"].i();require(offset%16==0&&offset<=bytes.size()&&length<=bytes.size()-offset);std::string dtype=desc["dtype"].s();const std::map<std::string,std::pair<int,int>>types={{"<f4",{1,4}},{"<i8",{7,8}},{"<i4",{6,4}},{"|i1",{3,1}},{"|u1",{2,1}},{"|b1",{9,1}}};auto type=types.at(dtype);Tensor t(ints(desc["shape"]),type.first);require(t.size()*type.second==length);for(size_t i=0;i<t.size();++i){const char*p=bytes.data()+offset+i*type.second;switch(type.first){case 1:{float v;std::memcpy(&v,p,4);t[i]=v;break;}case 7:{int64_t v;std::memcpy(&v,p,8);t[i]=float(v);break;}case 6:{int32_t v;std::memcpy(&v,p,4);t[i]=float(v);break;}case 3:t[i]=int8_t(*p);break;default:t[i]=uint8_t(*p);break;}}tensors.push_back(std::move(t));}for(auto&g:manifest["graphs"].object)graphs.emplace(g.first,compile(g.second));}
    std::vector<Tensor>run(Graph&g,Values values,const std::string&name=""){for(auto&c:g.constants)values[c.first]=c.second;for(size_t index=0;index<g.nodes.size();++index){const auto&n=g.nodes[index];std::vector<Tensor>out;try{out=execute(n,values);}catch(const std::exception&e){throw std::runtime_error(name+":"+n.desc["name"].s()+":"+e.what());}require(out.size()==n.desc["outputs"].array.size());for(size_t j=0;j<out.size();++j)values[n.desc["outputs"][j].s()]=std::move(out[j]);if(trace)trace(name,n,values);if(fuseLengthRegulator&&name=="encoder_raw.onnx"&&values.count("prediction_durations")){// 此时后续 length-regulator 图的输入均已就绪。
            return {lengthRegulate(values,values.at("prediction_durations")),values.at("prediction_durations")};}
            for(const auto&key:g.release[index])values.erase(key);}std::vector<Tensor>out;for(const auto&key:g.config["outputs"].array)out.push_back(values.at(key.s()));return out;}
    std::vector<Tensor>run(const std::string&name,Values values){return run(graphs.at(name),std::move(values),name);}
};
class AascTtsEngine {
    Json manifest;
    struct ConvState{Tensor tail;};
    struct AddState{std::vector<float>left,right;size_t lpos=0,rpos=0;};
    static Tensor add(AddState&s,const Tensor&a,const Tensor&b){require(a.shape.size()==3&&b.shape.size()==3&&a.shape[2]==b.shape[2]);s.left.insert(s.left.end(),a.p(),a.p()+a.size());s.right.insert(s.right.end(),b.p(),b.p()+b.size());size_t n=std::min(s.left.size()-s.lpos,s.right.size()-s.rpos);Tensor y({1,int64_t(n/a.shape[2]),a.shape[2]});for(size_t i=0;i<n;++i)y[i]=s.left[s.lpos+i]+s.right[s.rpos+i];s.lpos+=n;s.rpos+=n;
        // 只保留尚未对齐的短尾部，窗口随流式分块有界；不累积已经消费的整句特征。
        auto compact=[](std::vector<float>&buffer,size_t&position){if(position==buffer.size()){buffer.clear();position=0;return;}if(position>=4096){size_t remaining=buffer.size()-position;std::move(buffer.begin()+position,buffer.end(),buffer.begin());buffer.resize(remaining);position=0;}};
        compact(s.left,s.lpos);compact(s.right,s.rpos);return y;}
    Tensor conv(const Json&conf,ConvState&s,const Tensor&x,bool final){int channels=x.shape[1],count=x.shape[2],left=conf["pads"][0].i(),right=final?conf["pads"][1].i():0,old=s.tail.data?s.tail.shape[2]:left,width=old+count+right;auto&g=runtime.graphs.at(conf["file"].s());auto&w=g.constants.at("weights");int kernel=w.shape[2];Tensor work({1,channels,width});for(int c=0;c<channels;++c){if(s.tail.data)std::copy_n(s.tail.p()+c*old,old,work.p()+c*width);std::copy_n(x.p()+c*count,count,work.p()+c*width+old);}int emitted=std::max(0,width-kernel+1);Tensor y=emitted?runtime.run(conf["file"].s(),{{"x",work}})[0]:Tensor({1,w.shape[0],0});int keep=final?0:width-emitted;s.tail=Tensor({1,channels,keep});for(int c=0;c<channels;++c)std::copy_n(work.p()+c*width+emitted,keep,s.tail.p()+c*keep);return y;}
public:
    Runtime runtime;
    AascTtsEngine()=default;
    AascTtsEngine(const std::string&dir,bool win=true){load(dir,win);}
    void load(const std::string&bundleDir,bool winSaturate=true){std::string manifestPath=bundleDir+"/weights-manifest.json";{std::ifstream probe(manifestPath,std::ios::binary);if(!probe.good())manifestPath=bundleDir+"/manifest.json";}auto text=readFile(manifestPath);manifest=Parser{text}.parse();auto bytes=readFile(bundleDir+"/weights.bin");runtime.winSaturate=winSaturate;runtime.load(manifest,bytes);}
    std::vector<Tensor> encode(const std::vector<int32_t>&phones){Tensor ids({1,int64_t(phones.size())},6),speed(ids.shape);for(size_t i=0;i<phones.size();++i){require(phones[i]>=0&&phones[i]<192);ids[i]=phones[i];speed[i]=1.f;}return runtime.run("encoder_raw.onnx",{{"inputs",ids},{"speed_ratios",speed}});}
    Tensor decodeMel(const Tensor&features){int64_t total=features.shape[1],remaining=total,offset=0;std::vector<int64_t>widths;while(remaining>32){int64_t width=std::min<int64_t>(64,((remaining-1)/32)*32);widths.push_back(width);remaining-=width;}widths.push_back(remaining);std::array<Tensor,4>states;for(auto&s:states)s=Tensor({1,1,128});std::array<std::array<ConvState,3>,2>convs;std::array<std::array<AddState,2>,2>adds;std::vector<float>mels;mels.reserve(total*80);
        for(size_t part=0;part<widths.size();++part){int64_t width=widths[part];bool final=part+1==widths.size();Tensor value({1,width,256});std::copy_n(features.p()+offset*256,width*256,value.p());offset+=width;
            for(int block=0;block<2;++block){auto&conf=manifest["decoder"]["blocks"][block];const auto&alpha=runtime.weight(conf["alpha"].i());Tensor residual(value.shape);for(size_t j=0;j<value.size();++j)residual[j]=value[j]*alpha[alpha.size()==1?0:j%alpha.size()];Tensor input=value;input.shape={value.shape[1],1,256};auto decoded=runtime.run(conf["lstm"].s(),{{conf["input"].s(),input},{"h"+std::to_string(block+1),states[block*2]},{"c"+std::to_string(block+1),states[block*2+1]}});states[block*2]=decoded[1];states[block*2+1]=decoded[2];Tensor repeated({1,value.shape[1],256});for(int64_t t=0;t<value.shape[1];++t)for(int c=0;c<256;++c)repeated[t*256+c]=decoded[0][t*128+c%128];Tensor ff=transpose(value,{0,2,1});for(int layer=0;layer<3;++layer){auto raw=conv(conf["conv"][layer],convs[block][layer],ff,final);int64_t channels=raw.shape[1]/2,time=raw.shape[2];ff=Tensor({1,channels,time});for(int64_t c=0;c<channels;++c)for(int64_t t=0;t<time;++t){size_t j=c*time+t;float gate=std::clamp(raw[(c+channels)*time+t],-80.f,80.f);ff[j]=raw[j]/(1.f+std::exp(-gate));}}value=add(adds[block][1],add(adds[block][0],transpose(ff,{0,2,1}),repeated),residual);}
            auto projected=runtime.run(manifest["decoder"]["projection"].s(),{{"input.52",value}})[0];const auto&bias=runtime.weight(manifest["decoder"]["bias"].i());for(size_t j=0;j<projected.size();++j)mels.push_back(projected[j]+bias[j%80]);}
        require(mels.size()==size_t(total)*80);Tensor mel({1,80,total});for(int64_t t=0;t<total;++t)for(int c=0;c<80;++c)mel[c*total+t]=mels[t*80+c]*.25f;return mel;
    }
    std::vector<float>vocode(const Tensor&mel){Tensor control({},7);control[0]=2;auto out=runtime.run("vocoder.onnx",{{"mel",mel},{"state1_in",Tensor({1,128})},{"state2_in",Tensor({1,64})},{"streaming_control",control}})[0];for(float x:*out.data)require(std::isfinite(x));return *out.data;}
    std::vector<float>synthesize(const Json&chunk,const Json&silences,size_t sampleBudget){std::vector<int32_t>phones;for(auto&id:chunk.array)phones.push_back(id.kind==Json::Bool?int(id.number):int(id.i()));auto encoded=encode(phones);auto&features=encoded[0];require(features.shape.size()==3&&features.shape[0]==1&&features.shape[1]>0&&features.shape[2]==256);require(size_t(features.shape[1])<=sampleBudget/300);for(float x:*features.data)require(std::isfinite(x));auto samples=vocode(decodeMel(features));require(samples.size()<=sampleBudget);if(silences.kind==Json::Null||silences.array.empty())return samples;require(encoded[1].size()==phones.size());std::vector<size_t>positions;size_t sum=0;for(float x:*encoded[1].data){require(std::isfinite(x)&&x>=0&&x==std::floor(x)&&x<=sampleBudget/300);sum+=size_t(x)*300;positions.push_back(sum);}require(sum==samples.size());auto events=silences.array;std::stable_sort(events.begin(),events.end(),[](const Json&a,const Json&b){return a["phoneIndex"].i()<b["phoneIndex"].i();});std::vector<float>out;size_t previous=0;for(auto&e:events){size_t pos=positions.at(e["phoneIndex"].i()),silence=size_t(std::floor(e["durationMs"].n()*24+.5));require(out.size()+pos-previous+silence<=sampleBudget);out.insert(out.end(),samples.begin()+previous,samples.begin()+pos);out.insert(out.end(),silence,0.f);previous=pos;}require(out.size()+samples.size()-previous<=sampleBudget);out.insert(out.end(),samples.begin()+previous,samples.end());return out;}
};
// 独立实现 Sonic 0.2.0 的 24kHz/单声道/quality=1 路径。
// AMDF 全采样搜索、历史音高选择、整数线性交叠、两阶段 flush 均保持原语义。
// 兼容性参照：https://github.com/waywardgeek/sonic/blob/release-0.2.0/sonic.c
inline std::vector<int16_t>sonicRate(const std::vector<int16_t>&pcm,float rate){
    require(rate>=.1f&&rate<=10.f);if(pcm.empty()||rate==1.f)return pcm;
    if(rate<=1.00001f&&rate>=.99999f)return pcm;
    constexpr int minPeriod=24000/400,maxPeriod=24000/65,lookahead=2*maxPeriod;
    std::vector<int16_t>input=pcm,out;out.reserve(size_t(pcm.size()/rate)+lookahead*4);int previousPeriod=0,previousDiff=0,copyRemaining=0;size_t position=0;
    auto append=[&](const int16_t*p,int n){require(n>=0);out.insert(out.end(),p,p+n);};
    auto overlap=[&](const int16_t*down,const int16_t*up,int n){require(n>0);size_t start=out.size();out.resize(start+n);for(int i=0;i<n;++i)out[start+i]=int16_t((int(down[i])*(n-i)+int(up[i])*i)/n);};
    auto process=[&](){while(position+lookahead<=input.size()){
        const int16_t*p=input.data()+position;
        if(copyRemaining){int n=std::min(copyRemaining,lookahead);append(p,n);position+=n;copyRemaining-=n;continue;}
        uint64_t bestDiff=1,worstDiff=0;int best=0,worst=255;
        for(int period=minPeriod;period<=maxPeriod;++period){uint64_t diff=0;for(int i=0;i<period;++i)diff+=unsigned(std::abs(int(p[i])-int(p[i+period])));if(diff*best<bestDiff*period){bestDiff=diff;best=period;}if(diff*worst>worstDiff*period){worstDiff=diff;worst=period;}}
        int minDiff=int(bestDiff/best),maxDiff=int(worstDiff/worst),period=best;
        if(minDiff!=0&&previousPeriod!=0&&maxDiff<=minDiff*3&&minDiff*2>previousDiff*3)period=previousPeriod;
        previousPeriod=best;previousDiff=minDiff;
        if(rate>1.f){int n;if(rate>=2.f)n=int(period/(rate-1.f));else{n=period;copyRemaining=int(period*(2.f-rate)/(rate-1.f));}overlap(p,p+period,n);position+=period+n;}
        else{int n;if(rate<.5f)n=int(period*rate/(1.f-rate));else{n=period;copyRemaining=int(period*(2.f*rate-1.f)/(1.f-rate));}append(p,period);overlap(p+period,p,n);position+=n;}
    }};
    process();size_t remaining=input.size()-position;size_t expected=out.size()+size_t(float(remaining)/rate+.5f);input.resize(input.size()+2*lookahead,0);process();if(out.size()>expected)out.resize(expected);return out;
}
constexpr float rates[] = {0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.99999cp-2f,
                           0x1.000000p-1f,
                           0x1.333334p-1f,
                           0x1.666668p-1f,
                           0x1.99999ap-1f,
                           0x1.ccccccp-1f,
                           1.f,
                           0x1.19999ap+0f,
                           0x1.333334p+0f,
                           0x1.4cccccp+0f,
                           0x1.666666p+0f,
                           0x1.800000p+0f,
                           0x1.999998p+0f,
                           0x1.b33334p+0f,
                           0x1.cccccep+0f,
                           0x1.e66666p+0f,
                           2.f};
inline std::vector<float> validate(const Json &request) {
    require(request.kind == Json::Object && request["id"].kind == Json::String);
    size_t chars = 0;
    for (unsigned char c : request["id"].str)
        if ((c & 192) != 128) ++chars;
    require(chars <= 64);
    auto &chunks = request["chunks"];
    require(chunks.kind == Json::Array && chunks.array.size() >= 1 && chunks.array.size() <= 256);
    auto &speed = request["speed"];
    int64_t value = request.object.count("speed") ? speed.i() : 0;
    require(value >= -10 && value <= 10);
    size_t total = 0;
    for (auto &chunk : chunks.array) {
        require(chunk.kind == Json::Array && chunk.array.size() >= 1 && chunk.array.size() <= 4096);
        bool hasInteger = false;
        for (auto &id : chunk.array) {
            // np.asarray 会把混合整数/布尔数组提升为整数；全布尔数组仍拒绝。
            if (id.kind == Json::Bool) continue;
            auto n = id.i();
            require(n >= 0 && n < 192);
            hasInteger = true;
        }
        require(hasInteger);
        total += chunk.array.size();
    }
    require(total <= 16384);
    auto &silences = request["silences"];
    double silenceTotal = 0;
    if (silences.kind != Json::Null) {
        require(silences.kind == Json::Array && silences.array.size() == chunks.array.size());
        for (size_t i = 0; i < chunks.array.size(); ++i) {
            auto &events = silences[i];
            require(events.kind == Json::Array && events.array.size() <= 4096);
            double sum = 0;
            for (auto &event : events.array) {
                require(event.kind == Json::Object);
                auto index = event["phoneIndex"].i();
                double ms = event["durationMs"].n();
                require(index >= 0 && size_t(index) < chunks[i].array.size() && ms >= 0 && ms <= 120000);
                sum += ms;
            }
            require(sum <= 120000);
            silenceTotal += sum;
        }
        require(silenceTotal <= 120000);
    }
    auto &segment = request["segmentRates"];
    if (segment.kind != Json::Null) require(segment.kind == Json::Array && segment.array.size() == chunks.array.size());
    std::vector<float> result;
    for (size_t i = 0; i < chunks.array.size(); ++i) {
        double ratio = segment.kind == Json::Null ? 1 : segment[i].n();
        require(ratio >= .1 && ratio <= 10);
        float rate = float(double(rates[value + 10]) * ratio);
        require(rate >= .1 && rate <= 10);
        result.push_back(rate);
    }
    return result;
}
inline std::string wav(const std::vector<int16_t> &pcm) {
    std::string out;
    auto word = [&](uint32_t n, int bytes) {
        for (int i = 0; i < bytes; ++i) out += char((n >> (i * 8)) & 255);
    };
    out += "RIFF";
    word(pcm.size() * 2 + 38, 4);
    out += "WAVEfmt ";
    word(18, 4);
    word(1, 2);
    word(1, 2);
    word(24000, 4);
    word(48000, 4);
    word(2, 2);
    word(16, 2);
    word(0, 2);
    out += "data";
    word(pcm.size() * 2, 4);
    for (int16_t n : pcm) word(uint16_t(n), 2);
    return out;
}
inline std::string base64(const std::string &bytes) {
    const char *table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((bytes.size() + 2) / 3 * 4);
    for (size_t i = 0; i < bytes.size(); i += 3) {
        uint32_t n = uint8_t(bytes[i]) << 16;
        if (i + 1 < bytes.size()) n |= uint8_t(bytes[i + 1]) << 8;
        if (i + 2 < bytes.size()) n |= uint8_t(bytes[i + 2]);
        out += table[n >> 18];
        out += table[(n >> 12) & 63];
        out += i + 1 < bytes.size() ? table[(n >> 6) & 63] : '=';
        out += i + 2 < bytes.size() ? table[n & 63] : '=';
    }
    return out;
}
inline std::string synthesize(AascTtsEngine &engine, const Json &request, const std::vector<float> &speed) {
    std::vector<int16_t> output;
    size_t total = 0;
    auto &chunks = request["chunks"];
    require(chunks.array.size() <= 256);
    for (size_t index = 0; index < chunks.array.size(); ++index) {
        auto &silence = request["silences"].kind == Json::Null ? request["silences"] : request["silences"][index];
        auto samples = engine.synthesize(chunks[index], silence, 24000 * 120 - total);
        total += samples.size();
        require(total <= 24000 * 120);
        std::vector<int16_t> pcm(samples.size());
        // 统一按原 DLL 0f68d8 向零截断转 int16，并在 0f5e00 段首尾各清零 1 帧（300 采样）。
        for (size_t i = 0; i < samples.size(); ++i) {
            float scaled = std::clamp(samples[i], -1.f, 1.f) * 32767.f;
            pcm[i] = int16_t(scaled);
        }
        if (pcm.size() >= 300) {
            std::fill_n(pcm.begin(), 300, 0);
            std::fill(pcm.end() - 300, pcm.end(), 0);
        }
        auto converted = sonicRate(pcm, speed[index]);
        require(output.size() + converted.size() <= (16 * 1024 * 1024 - 46) / 2);
        output.insert(output.end(), converted.begin(), converted.end());
    }
    return wav(output);
}
} // namespace aasc_tts
using AascTtsEngine = aasc_tts::AascTtsEngine;
