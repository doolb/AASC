#!/usr/bin/env python3
"""从 NVIDIA 官方 CUDA 12.3 分发包安装截图编码所需运行库。"""
import argparse
import hashlib
import io
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

BASE = "https://developer.download.nvidia.com/compute/cuda/redist/"
PACKAGES = (
    ("cuda_cudart/windows-x86_64/cuda_cudart-windows-x86_64-12.3.101-archive.zip", "310a71bc9c92d6e61eeddf3489cc195519665fbfaca16c618b03da0ac5ea9f7d", "cuda_cudart-windows-x86_64-12.3.101-archive", "cudart64_12.dll", "NVIDIA-CUDA-runtime-LICENSE.txt"),
    ("libnvjpeg/windows-x86_64/libnvjpeg-windows-x86_64-12.3.0.81-archive.zip", "6cd5fc8ae477ea67c6d11f6c9d04fcf382e43378ee774b8a52b94ac68ee68b8c", "libnvjpeg-windows-x86_64-12.3.0.81-archive", "nvjpeg64_12.dll", "NVIDIA-nvJPEG-LICENSE.txt"),
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for url, expected, root, dll, license_name in PACKAGES:
        with urlopen(BASE + url, timeout=60) as response:
            data = response.read(10 * 1024 * 1024 + 1)
        if len(data) > 10 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"CUDA 分发包校验失败：{url}")
        with ZipFile(io.BytesIO(data)) as archive:
            # 仅复制已知文件，避免压缩包路径影响输出目录。
            for member, name in ((f"{root}/bin/{dll}", dll), (f"{root}/LICENSE", license_name)):
                path = args.output / name
                temp = path.with_name(path.name + ".tmp")
                temp.write_bytes(archive.read(member))
                temp.replace(path)
        print(f"已安装 {dll}（校验通过）")


if __name__ == "__main__":
    main()
