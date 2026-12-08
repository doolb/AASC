"""原生整数内核独立参照测试，以及 PCM 转换前的 float32 数值验收。"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
BUNDLE = ROOT.parent / 'tts-server/models/onnx-cpu'

DRIVER = r'''
#define main production_worker_main
#include SOURCE
#undef main
int main(int argc, char** argv) {
    if (argc == 3) {
        Engine engine(argv[1], std::string(argv[2]) == "1");
        std::string line; std::getline(std::cin, line); auto request = Parser{line}.parse(); validate(request);
        auto samples = engine.synthesize(request["chunks"][0], request["silences"], 24000 * 120);
        std::cout.write(reinterpret_cast<const char*>(samples.data()), samples.size() * sizeof(float));
        return 0;
    }
    // 独立逐对饱和参照，覆盖奇数 K、正/负溢出、多风险对同列和非零零点。
    uint32_t random = 7;
    for (size_t k : {1, 2, 3, 5, 32, 257}) for (size_t n : {1, 3, 19}) {
        Matrix matrix; matrix.k=k; matrix.n=n; matrix.sums.resize(n); matrix.transposed.resize(k*n);
        for (size_t c=0;c<n;++c) for (size_t j=0;j<k;++j) {
            random=random*1664525u+1013904223u;
            int w = c%3==0?127:c%3==1?-128:int(random%256)-128;
            matrix.transposed[c*k+j]=int8_t(w); matrix.sums[c]+=w;
        }
        for (size_t p=0;p<k/2;++p) for (size_t c=0;c<n;++c) {
            int pair=int(matrix.transposed[c*k+p*2])+matrix.transposed[c*k+p*2+1];
            if(pair>128||pair< -128){matrix.pairs.push_back(p);matrix.pairs.push_back(c);}
        }
        std::vector<uint8_t> a(11*k);
        for(auto& v:a){random=random*1664525u+1013904223u;v=random%256;}
        for(int az:{0,37,255}) for(int bz:{-5,0,7}) {
            auto result=matrix.multiply(a,az,bz);
            for(size_t row=0;row<11;++row)for(size_t c=0;c<n;++c){
                int32_t expected=0,asum=0;
                for(size_t j=0;j<k;j+=2){
                    int pair=int(a[row*k+j])*matrix.transposed[c*k+j];
                    if(j+1<k)pair+=int(a[row*k+j+1])*matrix.transposed[c*k+j+1];
                    expected+=std::clamp(pair,-32768,32767);
                }
                for(size_t j=0;j<k;++j)asum+=a[row*k+j];
                expected-=az*matrix.sums[c]+asum*bz-int(k)*az*bz;
                require(result[row*n+c]==expected);
            }
        }
    }
    const float source[]={0.f,.5f,1.5f,2.5f,254.5f,255.f};
    auto q=quantize(source,6);require(q.scale==1.f&&q.zero==0);
    require(q.data==std::vector<uint8_t>({0,0,2,2,254,255}));
    const float zero[]={0,0};q=quantize(zero,2);require(q.scale==1.f&&q.zero==0&&q.data==std::vector<uint8_t>({0,0}));
    std::cout<<"native kernels passed\n";
}
'''


@unittest.skipUnless(shutil.which('g++') and (BUNDLE / 'bundle.json').exists(), '需要本地系统 C++ 依赖和预解密包')
class NativeCpuTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='aasc-native-cpu-')
        cls.binary = Path(cls.temp.name) / 'test-kernels'
        source = Path(cls.temp.name) / 'driver.cpp'
        source.write_text(DRIVER.replace('SOURCE', json.dumps(str(ROOT / 'native_cpu_worker.cpp'))))
        subprocess.run(['g++', '-std=c++17', '-O3', '-I/usr/include/onnxruntime', str(source),
                        '-lonnxruntime', '-lsonic', '-o', str(cls.binary)], check=True, timeout=120)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_sparse_saturation_and_even_quantization(self):
        result = subprocess.check_output([str(self.binary)], timeout=10)
        self.assertEqual(result, b'native kernels passed\n')

    def test_float32_waveform_both_modes(self):
        manifest = ROOT / '.cache/ssml-refs-manifest.json'
        if not manifest.exists():
            self.skipTest('未安装本地 Wine 对照模型')
        from cpu_engine import CpuEngine
        rows = json.loads(manifest.read_text())
        directory = Path(rows[0]['directory'])
        models = [(directory / f'model-{i:03}.bin').read_bytes() for i in range(1, 4)]
        # 捕获模型输入只用于挑选测试音素，原生推理不读取参考特征或参考音频。
        metadata = json.loads((Path(rows[4]['directory']) / 's001-r001-i00.json').read_text())
        ids = np.fromfile(Path(rows[4]['directory']) / 's001-r001-i00.bin', dtype='<i4').reshape(metadata['shape']).reshape(-1).tolist()
        request = {'id': 'float-wave', 'chunks': [ids], 'speed': 0}
        env = {k: v for k, v in os.environ.items() if k != 'AASC_TTS_MODEL_LICENSE'}
        for mode in ('1', '0'):
            with self.subTest(winSaturate=mode):
                output = subprocess.check_output([str(self.binary), str(BUNDLE), mode],
                                                 input=json.dumps(request).encode(), env=env, timeout=30)
                actual = np.frombuffer(output, dtype='<f4')
                with patch('cpu_engine.load_model', side_effect=models):
                    oracle = CpuEngine('/unused', 'unused-test-source', win_saturate=mode == '1')
                expected = oracle.synthesize(ids)
                self.assertEqual(actual.shape, expected.shape)
                error = float(np.max(np.abs(actual - expected)))
                print(json.dumps({'winSaturate': mode, 'floatMaxAbsError': error}), flush=True)
                self.assertLessEqual(error, 1e-6)


if __name__ == '__main__':
    unittest.main()
