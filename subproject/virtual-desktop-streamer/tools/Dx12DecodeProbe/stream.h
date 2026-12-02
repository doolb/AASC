#pragma once
#include <array>
#include <fstream>
#include <iterator>
#include "parameters.h"
#include "../Dx12ComputeProbe/h264-ipcm.h"
#include "../Dx12ComputeProbe/cavlc-tables.h"
namespace decode {
using namespace probe::h264;
#include "../Dx12ComputeProbe/shaders/intra-core.h"
#include "shaders/decode-core.h"
#include "shaders/picture-core.h"
#include "shaders/deblock.h"
struct Frame { std::vector<uint8_t> rbsp; std::vector<Slice> slices; std::vector<uint8_t> annexB,headers; };
inline std::vector<uint8_t> readFile(const std::string& path) {
    std::ifstream input(path,std::ios::binary); if(!input) throw std::runtime_error("cannot read "+path);
    return {std::istreambuf_iterator<char>(input),std::istreambuf_iterator<char>()};
}
inline std::vector<std::vector<uint8_t>> nals(const std::vector<uint8_t>& bytes) {
    std::vector<std::vector<uint8_t>> result;
    size_t start=0;
    for(size_t i=0;i+3<=bytes.size();) {
        size_t prefix=0;
        if(bytes[i]==0 && bytes[i+1]==0) {
            if(bytes[i+2]==1) prefix=3;
            else if(i+4<=bytes.size() && bytes[i+2]==0 && bytes[i+3]==1) prefix=4;
        }
        if(!prefix) { ++i; continue; }
        if(start) {
            if(i==start) throw std::runtime_error("empty NAL");
            result.emplace_back(bytes.begin()+start,bytes.begin()+i);
        } else if(i!=0) throw std::runtime_error("AnnexB prefix expected");
        start=i+prefix; i=start;
    }
    if(!start || start>=bytes.size()) throw std::runtime_error("missing NAL payload");
    result.emplace_back(bytes.begin()+start,bytes.end()); return result;
}
inline std::vector<uint8_t> rbsp(const std::vector<uint8_t>& nal) {
    std::vector<uint8_t> result;
    unsigned zeros=0;
    for(size_t i=1;i<nal.size();++i) {
        unsigned v=nal[i];
        if(zeros>=2 && v==3) {
            // CABAC zero_word 的 AnnexB 终止防竞争字节可能位于 NAL 末尾；移除它，
            // 保留前面的零字。普通参数集不接受这种尾部扩展。
            if(i+1==nal.size()) {
                if((nal[0]&31)!=5) throw std::runtime_error("invalid terminal escape byte");
                break;
            }
            if(nal[i+1]>3) throw std::runtime_error("invalid escape byte");
            zeros=0; continue;
        }
        result.push_back(uint8_t(v)); zeros=v==0?zeros+1:0;
    }
    if(result.empty() || result.size()>64*1024*1024) throw std::runtime_error("NAL outside bounded subset");
    return result;
}
inline std::vector<Frame> parse(const std::vector<uint8_t>& bytes,unsigned width,unsigned height) {
    if(bytes.size()>256*1024*1024 || width==0 || height==0 || width%2 || height%2) throw std::runtime_error("decoder input limit");
    std::vector<Frame> frames; SequenceParameters s;PictureParameters p;bool haveSps=false,havePps=false;
    std::vector<uint8_t> spsNal,ppsNal;
    for(const auto& nal:nals(bytes)) {
        if(nal.empty() || (nal[0]&128)) throw std::runtime_error("invalid NAL header");
        unsigned type=nal[0]&31;
        if(type==7) { s=readSps(rbsp(nal));spsNal=nal;haveSps=true;continue; }
        if(type==8) { p=readPps(rbsp(nal));ppsNal=nal;havePps=true;continue; }
        if(type==6 || type==9 || type==12) { rbsp(nal);continue; }
        if(type!=5 || (nal[0]&96)==0 || !haveSps || !havePps || p.sps!=s.id) throw std::runtime_error("expected configured reference IDR");
        if(s.width!=width || s.height!=height) throw std::runtime_error("SPS dimensions mismatch");
        auto raw=rbsp(nal);auto slice=readSlice(raw,s,p);
        if(slice[2]==0) {
            frames.emplace_back();auto& header=frames.back().headers;
            for(const auto* n:{&spsNal,&ppsNal}) { header.insert(header.end(),{0,0,1});header.insert(header.end(),n->begin(),n->end()); }
        }
        if(frames.empty()) throw std::runtime_error("first slice must begin at macroblock zero");
        auto& frame=frames.back();
        if(!frame.slices.empty()) {
            const auto& prior=frame.slices.back();
            if(slice[2]<=prior[2] || slice[11]!=prior[11] || slice[12]!=prior[12] || slice[13]!=prior[13]) throw std::runtime_error("slice order or picture identity mismatch");
            frame.slices.back()[3]=slice[2];
        }
        slice[0]=uint32_t(frame.rbsp.size());slice[1]=uint32_t(raw.size());slice[3]=s.mw*s.mh;slice[4]+=slice[0]*8;
        frame.slices.push_back(slice);frame.rbsp.insert(frame.rbsp.end(),raw.begin(),raw.end());
        frame.annexB.insert(frame.annexB.end(),{0,0,1});frame.annexB.insert(frame.annexB.end(),nal.begin(),nal.end());
        if(frame.rbsp.size()>size_t(s.mw)*s.mh*4096) throw std::runtime_error("frame bitstream capacity");
    }
    if(frames.empty()) throw std::runtime_error("missing complete frame");
    return frames;
}
inline std::vector<uint8_t> reference(const Frame& frame,unsigned width,unsigned height) {
    unsigned mw=(width+15)/16,mh=(height+15)/16;
    std::vector<int> work(size_t(mw)*mh*64),pixels(size_t(mw)*mh*384);
    Picture picture{mw,mh,0,0,work.data(),pixels.data()};
    for(const auto& s:frame.slices) {
        Entropy e{};e.r={frame.rbsp.data(),s[4],(s[0]+s[1])*8,0};e.qp=int(s[5]);e.cabac=int(s[6]);entropyStart(e);
        picture.first=s[2];
        for(unsigned mb=s[2];mb<s[3];++mb) {
            picture.mb=mb;decodePictureMb(e,picture,int(s[10]));
            workSet(picture,mb,48,int(s[7]));workSet(picture,mb,49,int(s[8]));workSet(picture,mb,50,int(s[9]));
            if(e.cabac && !e.r.failed) { int end=terminate(e);if((end!=0)!=(mb+1==s[3])) e.r.failed=1; }
            if(e.r.failed) throw std::runtime_error("decode syntax violation at macroblock "+std::to_string(mb)+" bit "+std::to_string(e.r.bit));
        }
        endSlice(e);if(e.r.failed) throw std::runtime_error("invalid slice trailing bits");
    }
    for(unsigned mb=0;mb<mw*mh;++mb) { picture.mb=mb;deblockMb(picture); }
    std::vector<uint8_t> result(size_t(width)*height*3/2);
    for(int plane=0;plane<3;++plane) {
        unsigned w=plane==0?width:width/2,h=plane==0?height:height/2,base=plane==0?0:width*height+(plane-1)*width*height/4;
        for(unsigned y=0;y<h;++y) for(unsigned x=0;x<w;++x) result[base+y*w+x]=uint8_t(pixelAt(picture,pixelIndex(picture,plane,int(x),int(y))));
    }
    return result;
}
}
