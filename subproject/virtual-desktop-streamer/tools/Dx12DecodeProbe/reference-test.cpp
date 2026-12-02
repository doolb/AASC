#include "stream.h"
#include <iostream>
int main(int argc,char** argv) {
    try {
        if(argc!=5) throw std::runtime_error("reference-test input.h264 expected.i420 width height");
        decode::Entropy bounds{};
        decode::dequant(bounds,32767,51,0);
        if(!bounds.r.failed) throw std::runtime_error("dequantization overflow accepted");
        auto bytes=decode::readFile(argv[1]), expected=decode::readFile(argv[2]);
        unsigned width=std::stoul(argv[3]),height=std::stoul(argv[4]);
        auto frames=decode::parse(bytes,width,height); std::vector<uint8_t> actual;
        for(const auto& frame:frames) { auto pixels=decode::reference(frame,width,height); actual.insert(actual.end(),pixels.begin(),pixels.end()); }
        if(actual!=expected) {
            size_t first=0,count=0;for(size_t i=0;i<std::min(actual.size(),expected.size());++i) if(actual[i]!=expected[i]) { if(count++==0) first=i; }
            throw std::runtime_error("decoded pixel mismatch count="+std::to_string(count)+" first="+std::to_string(first)+" actual="+std::to_string(actual[first])+" expected="+std::to_string(expected[first]));
        }
        // 完整帧边界处截断仍是合法短流；只测试明确损坏的首帧载荷。
        auto damagedSource=frames.front().headers;
        damagedSource.insert(damagedSource.end(),frames.front().annexB.begin(),frames.front().annexB.end());
        unsigned rejected=0;
        for(size_t cut:std::array<size_t,4>{0,1,damagedSource.size()/2,frames.front().slices.front()[6]?damagedSource.size()/3:damagedSource.size()-1}) {
            try { auto bad=decode::parse(std::vector<uint8_t>(damagedSource.begin(),damagedSource.begin()+cut),width,height); for(auto& frame:bad) decode::reference(frame,width,height); }
            catch(const std::exception&) { ++rejected; }
        }
        if(rejected!=4) throw std::runtime_error("truncation accepted");
        std::cout << "decode reference: " << frames.size() << " frames matched, 4 truncations rejected\n";
    } catch(const std::exception& ex) { std::cerr << ex.what() << '\n'; return 1; }
}
