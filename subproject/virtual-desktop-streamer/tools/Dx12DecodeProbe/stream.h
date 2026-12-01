#pragma once
#include <array>
#include <fstream>
#include <iterator>
#include "../Dx12ComputeProbe/h264-ipcm.h"
#include "../Dx12ComputeProbe/cavlc-tables.h"
namespace decode {
using namespace probe::h264;
#include "../Dx12ComputeProbe/shaders/intra-core.h"
#include "shaders/decode-core.h"
struct Frame { std::vector<uint8_t> rbsp; std::vector<std::array<uint32_t,2>> slices; std::vector<uint8_t> annexB; };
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
            if(i+1==nal.size() || nal[i+1]>3) throw std::runtime_error("invalid escape byte");
            zeros=0; continue;
        }
        result.push_back(uint8_t(v)); zeros=v==0?zeros+1:0;
    }
    if(result.empty() || result.size()>4096) throw std::runtime_error("NAL outside bounded subset");
    return result;
}
inline std::vector<Frame> parse(const std::vector<uint8_t>& bytes,unsigned width,unsigned height) {
    const auto headers=nals(Encoder(width,height).headers());
    const unsigned count=((width+15)/16)*((height+15)/16);
    std::vector<Frame> frames; bool sps=false,pps=false;
    for(const auto& nal:nals(bytes)) {
        if(nal[0]==0x67) { if(nal!=headers[0]) throw std::runtime_error("SPS outside current encoder subset"); sps=true; continue; }
        if(nal[0]==0x68) { if(nal!=headers[1]) throw std::runtime_error("PPS outside current encoder subset"); pps=true; continue; }
        if(nal[0]!=0x65 || !sps || !pps) throw std::runtime_error("expected configured IDR");
        auto raw=rbsp(nal); Reader reader{raw.data(),0,unsigned(raw.size()*8),0};
        unsigned first=ue(reader);
        if(reader.failed || first>=count) throw std::runtime_error("invalid macroblock index");
        if(first==0) {
            if(!frames.empty() && frames.back().slices.size()!=count) throw std::runtime_error("incomplete previous frame");
            frames.emplace_back();
        }
        if(frames.empty() || first!=frames.back().slices.size()) throw std::runtime_error("nonconsecutive macroblock");
        auto& frame=frames.back();
        frame.slices.push_back({uint32_t(frame.rbsp.size()),uint32_t(raw.size())});
        frame.rbsp.insert(frame.rbsp.end(),raw.begin(),raw.end());
        frame.annexB.insert(frame.annexB.end(),{0,0,1}); frame.annexB.insert(frame.annexB.end(),nal.begin(),nal.end());
    }
    if(frames.empty() || frames.back().slices.size()!=count) throw std::runtime_error("incomplete final frame");
    return frames;
}
inline std::vector<uint8_t> reference(const Frame& frame,unsigned width,unsigned height) {
    std::vector<uint8_t> result(size_t(width)*height*3/2);
    for(unsigned mb=0;mb<frame.slices.size();++mb) {
        const auto slice=frame.slices[mb]; Reader reader{frame.rbsp.data(),slice[0]*8,(slice[0]+slice[1])*8,0};
        int pixels[384]; decodeMacroblock(reader,mb,pixels);
        if(reader.failed) throw std::runtime_error("decode subset violation at macroblock "+std::to_string(mb));
        unsigned mx=mb%((width+15)/16),my=mb/((width+15)/16);
        for(unsigned plane=0;plane<3;++plane) {
            unsigned side=plane==0?16:8,w=plane==0?width:width/2,h=plane==0?height:height/2;
            unsigned base=plane==0?0:width*height+(plane-1)*width*height/4,source=plane==0?0:256+(plane-1)*64;
            for(unsigned y=0;y<side;++y) for(unsigned x=0;x<side;++x)
                if(mx*side+x<w && my*side+y<h) result[base+(my*side+y)*w+mx*side+x]=uint8_t(pixels[source+y*side+x]);
        }
    }
    return result;
}
}
