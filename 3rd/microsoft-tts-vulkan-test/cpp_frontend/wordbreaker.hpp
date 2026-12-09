#pragma once
#include "language_resources.hpp"
#include <cmath>
#include <optional>
#if defined(__SSE2__)
#include <emmintrin.h>
#elif defined(__aarch64__)
#include <arm_neon.h>
#endif

namespace cpp_frontend {
inline int nativeCharacterClass(uint32_t code) {
    require(code<=65535,"分词字符无效");
    const auto range=[&](uint32_t first,uint32_t last){return code>=first && code<=last;};
    const auto mask=[&](uint32_t first,uint32_t last,uint64_t bits){return range(first,last) && ((bits>>(code-first))&1);};
    if(range(0x4e00,0x9fcc))return 1;
    if(range(0x30,0x39)||range(0x2460,0x249b)||range(0x24ea,0x24ff)||range(0xff10,0xff19))return 2;
    if(mask(0x41,0x7a,0x3ffffff03ffffffULL)||mask(0xc0,0xf6,0x7fffffff7fffffULL)||range(0xf8,0x24f)||
        range(0x249c,0x24e9)||range(0xff21,0xff3a)||range(0xff41,0xff5a))return 3;
    if(mask(0x20,0x40,0x1fc00ffffULL)||mask(0x5b,0x7e,0xf0000003fULL)||range(0xa1,0xbf)||code==0xd7||
        code==0xf7||range(0x2012,0x2027)||mask(0x2030,0x2064,0x1c7fffffffffffULL)||range(0x3001,0x302f)||
        code==0x30fb||range(0xfe50,0xfe6b)||mask(0xff01,0xff40,0xfc000000fe007fffULL)||range(0xff5b,0xff65))return 4;
    return 5;
}
inline bool nativeWordSpace(uint32_t code) {
    return code<0x20 || (code>=0x80 && code<0xa0) || (code>=0x2000 && code<0x200c) ||
        code==0x20 || code==0x7f || code==0x3000;
}
inline std::vector<std::u16string> nativeWordsFromLabels(const std::u16string& text,std::vector<uint32_t> labels) {
    require(text.size()<=1024 && labels.size()==text.size() &&
        std::all_of(labels.begin(),labels.end(),[](uint32_t v){return v<4;}),"分词边界输入无效");
    std::vector<std::u16string> result;size_t start=0,size=0;int previous=0;
    const auto flush=[&] {
        size_t first=start,last=start+size;
        while(first<last && nativeWordSpace(text[first]))++first;
        while(last>first && nativeWordSpace(text[last-1]))--last;
        if(first<last)result.push_back(text.substr(first,last-first));
        start+=size;size=0;
    };
    const auto repeatCode=[](uint32_t c){return c==0x2d||c==0x2e||c==0x2026||c==0x2014||c==0x2015;};
    for(size_t i=0;i<text.size();++i) {
        const uint32_t code=text[i];int category=nativeCharacterClass(code);
        if(i+1<labels.size() && (labels[i+1]==1||labels[i+1]==2)) {
            if(labels[i]==2)labels[i]=1;
            else if(labels[i]==3)labels[i]=0;
        }
        if(nativeWordSpace(code) && size) {flush();labels[i]=3;}
        const uint32_t before=i?text[i-1]:0xffffffff,after=i+1<text.size()?text[i+1]:0xffffffff;
        if(!size) {
            if(i+1<text.size() && category==4 && code==after && repeatCode(code))labels[i]=0;
            else if(i+1<text.size() && (category==2||category==3||category==5))labels[i]=0;
        } else {
            switch(category) {
            case 1: if(previous!=1)flush();break;
            case 2: labels[i]=previous==4 ? (before==0x25||before==0x2e) : previous==2;break;
            case 3: labels[i]=previous==4 ? ((before==0x27||before==0x2d) &&
                ((code>=0x41&&code<=0x5a)||(code>=0x61&&code<=0x7a))) : previous==3;break;
            case 5: labels[i]=previous==4 ? (before==0x27||before==0x2d) : previous==5;break;
            case 4: {
                bool joinLetter=previous==3 && (code==0x27||code==0x2d) && i+1<text.size() && nativeCharacterClass(after)==3;
                bool joinDigit=previous==2 && code==0x2e && i+1<text.size() && nativeCharacterClass(after)==2;
                bool repeat=previous==4 && code==before && repeatCode(code);
                const uint32_t rules[6]={0,0,code==0x25?2u:joinDigit?1u:3u,joinLetter?1u:3u,
                    code!=before?0u:repeat?1u:3u,0};
                labels[i]=rules[previous];break;
            }
            }
            if((labels[i]==0||labels[i]==3) && size)flush();
        }
        ++size;if(labels[i]==2||labels[i]==3)flush();previous=category;
    }
    if(size)flush();
    return result;
}
namespace wordbreaker_detail {
// volatile 收敛用于阻止 ARM 编译器合并乘加，保持参考实现 Math.fround 的每个舍入点。
inline float f(float value) {volatile float rounded=value;return rounded;}
struct Floats {
    ResourceSlice bytes;
    float operator[](size_t i) const {return bytes.f32(i*4);}
};
inline Floats floats(ResourceSlice bytes,size_t at,size_t count) {
    auto out=bytes.sub(at,count*4);
    for(size_t i=0;i<count;++i) {float v=out.f32(i*4);require(std::isfinite(v)&&std::abs(v)<=1e6f,"分词模型浮点值无效");}
    return {out};
}
inline void dense(const Floats& weights,const float* input,const Floats& bias,size_t rows,size_t width,float* output) {
    for(size_t row=0;row<rows;++row) {
        float lanes[4]{};
#if defined(__SSE2__)
        __m128 accum=_mm_setzero_ps();
        for(size_t col=0;col<width;col+=4) {
            __m128 w;std::memcpy(&w,weights.bytes.data+(row*width+col)*4,16);
            accum=_mm_add_ps(accum,_mm_mul_ps(w,_mm_loadu_ps(input+col)));
        }
        _mm_storeu_ps(lanes,accum);
#elif defined(__aarch64__)
        float32x4_t accum=vdupq_n_f32(0);
        for(size_t col=0;col<width;col+=4) {
            float32x4_t w;std::memcpy(&w,weights.bytes.data+(row*width+col)*4,16);
            // 显式物化乘积，禁止将 vadd/vmul 优化为一次舍入的 FMLA。
            volatile float32x4_t product=vmulq_f32(w,vld1q_f32(input+col));
            accum=vaddq_f32(accum,product);
        }
        vst1q_f32(lanes,accum);
#else
        for(size_t col=0;col<width;col+=4)for(size_t lane=0;lane<4;++lane)
            lanes[lane]=f(lanes[lane]+f(weights[row*width+col+lane]*input[col+lane]));
#endif
        output[row]=f(f(f(f(lanes[0]+lanes[1])+lanes[2])+lanes[3])+bias[row]);
    }
}
inline float sigmoid(float value) {return f(1.0f/f(1.0f+f(float(std::exp(-double(value))))));}
inline float tanh(float value) {return f(float(std::tanh(double(value))));}
struct Model {
    Floats weights,bias,inputPeephole,forgetPeephole,outputPeephole;
    float initialHidden=0,initialCell=0;
};
using Vector=std::array<float,64>;
inline void step(const Model& model,const float* input,Vector& hidden,Vector& cell) {
    std::array<float,128> combined{};std::copy_n(input,64,combined.begin());std::copy(hidden.begin(),hidden.end(),combined.begin()+64);
    std::array<float,256> gates{};dense(model.weights,combined.data(),model.bias,256,128,gates.data());
    for(size_t i=0;i<64;++i) {
        float inputGate=sigmoid(f(gates[i]+f(cell[i]*model.inputPeephole[i])));
        float forgetGate=sigmoid(f(gates[i+64]+f(cell[i]*model.forgetPeephole[i])));
        float nextCell=f(f(forgetGate*cell[i])+f(inputGate*tanh(gates[i+128])));
        float outputGate=sigmoid(f(gates[i+192]+f(nextCell*model.outputPeephole[i])));
        cell[i]=nextCell;hidden[i]=f(outputGate*tanh(nextCell));
    }
}
} // namespace wordbreaker_detail
class WordBreaker {
    ResourceSlice bytes_;
    wordbreaker_detail::Model forward_,backward_;
    wordbreaker_detail::Floats outputWeights_,outputBias_,vectors_;
public:
    explicit WordBreaker(ResourceSlice bytes):bytes_(std::move(bytes)) {
        using namespace wordbreaker_detail;
        require(bytes_.size>=128 && bytes_.size<=8*1024*1024,"分词模型大小无效");
        const auto u32=[&](size_t at){return bytes_.u32(at);};
        const auto u16=[&](size_t at){return bytes_.u16(at);};
        const size_t network=u32(0),networkBytes=u32(4),embedding=u32(8),vocabulary=u32(12),dimension=u32(16);
        require(network==24 && networkBytes>=64 && network+networkBytes<=embedding && dimension==64 &&
            vocabulary>=20947 && vocabulary<=65536 && embedding+vocabulary*dimension*4<=bytes_.size,"分词网络头无效");
        auto signature=resourceGuid("3a9b05bf4a74a44982143e46368344b5");
        require(std::equal(signature.begin(),signature.end(),bytes_.data+network)&&u32(network+16)==3,"分词网络签名无效");
        size_t table=network+u32(network+24);require(u32(table)==2,"分词网络层数无效");
        size_t bidirectional=table+u32(table+4),linear=table+u32(table+8);
        const auto checkLayer=[&](size_t at,size_t minimum,size_t size){
            require(at>=network && size>=minimum && at+size<=network+networkBytes,"分词网络层越界");
        };
        require(u16(bidirectional)==64 && u16(bidirectional+2)==128 && u16(bidirectional+4)==0x103 &&
            u32(bidirectional+12)==20,"双向分词网络布局无效");
        checkLayer(bidirectional,32,u32(bidirectional+8));
        const auto child=[&](size_t at)->Model {
            size_t size=u32(at+100);checkLayer(at,112,size);
            require(u16(at)==64 && u16(at+2)==64 && u16(at+10)==64 && u16(at+4)==0x100 &&
                u16(at+14)==1 && u16(at+76)==512 && u32(at+80)==0 && u16(at+84)==0,"LSTM 层布局无效");
            const auto read=[&](size_t field,size_t count){
                size_t start=at+u32(at+field);require(start>=at && start+count*4<=at+size,"LSTM 浮点区越界");
                return floats(bytes_,start,count);
            };
            Model out;out.initialCell=floats(bytes_,at+16,1)[0];out.initialHidden=floats(bytes_,at+20,1)[0];
            out.weights=read(64,4*64*128);out.bias=read(56,4*64);
            out.inputPeephole=read(88,64);out.forgetPeephole=read(92,64);out.outputPeephole=read(96,64);return out;
        };
        forward_=child(bidirectional+u32(bidirectional+16));backward_=child(bidirectional+u32(bidirectional+20));
        require(u16(linear)==128 && u16(linear+2)==4 && u16(linear+4)==1 && u16(linear+6)==1 && u16(linear+8)==512,
            "分词输出层布局无效");
        checkLayer(linear,28,u32(linear+16));
        outputWeights_=floats(bytes_,linear+28+u16(linear+10),512);
        outputBias_=floats(bytes_,linear+28+u16(linear+12),4);
        vectors_=floats(bytes_,embedding,vocabulary*dimension);
    }
    std::vector<uint32_t> predict(const std::u16string& text) const {
        using namespace wordbreaker_detail;
        require(!text.empty() && text.size()<=1024 && text.find(char16_t(0))==std::u16string::npos,"分词文本无效");
        std::vector<uint32_t> ids{0};
        for(auto code:text) {int category=nativeCharacterClass(code);ids.push_back(category==1?code-0x4e00+6:category);}
        ids.push_back(1);while(ids.size()%20)ids.push_back(1);
        Vector hidden,cell;hidden.fill(forward_.initialHidden);cell.fill(forward_.initialCell);
        std::vector<uint32_t> labels;labels.reserve(ids.size());
        for(size_t offset=0;offset<ids.size();offset+=20) {
            std::array<Vector,20> inputs,left,right;
            for(size_t i=0;i<20;++i)for(size_t j=0;j<64;++j)inputs[i][j]=vectors_[ids[offset+i]*64+j];
            for(size_t i=0;i<20;++i) {step(forward_,inputs[i].data(),hidden,cell);left[i]=hidden;}
            Vector backHidden,backCell;backHidden.fill(backward_.initialHidden);backCell.fill(backward_.initialCell);
            for(int i=19;i>=0;--i) {step(backward_,inputs[i].data(),backHidden,backCell);right[i]=backHidden;}
            for(size_t i=0;i<20;++i) {
                std::array<float,128> joined;std::copy(left[i].begin(),left[i].end(),joined.begin());
                std::copy(right[i].begin(),right[i].end(),joined.begin()+64);
                std::array<float,4> scores;dense(outputWeights_,joined.data(),outputBias_,4,128,scores.data());
                uint32_t best=0;for(uint32_t label=1;label<4;++label)if(scores[label]>scores[best])best=label;
                labels.push_back(best);
            }
        }
        return {labels.begin()+1,labels.begin()+1+text.size()};
    }
    std::vector<std::u16string> segment(const std::u16string& text) const {return nativeWordsFromLabels(text,predict(text));}
    ResourceSlice resource() const {return bytes_;}
};
inline WordBreaker parseNativeWordBreaker(ResourceSlice bytes) {return WordBreaker(std::move(bytes));}
inline std::optional<WordBreaker> loadNativeWordBreaker(const std::string& directory) {
    auto bytes=loadLanguageResource(directory,"MSTTSLocZhCN.dat","d9109000cf9a884a82307dc350c7794d",
        "d9109000cf9a884a82307dc350c7794d",8*1024*1024);
    if(!bytes)return std::nullopt;
    return WordBreaker(bytes);
}
} // namespace cpp_frontend
