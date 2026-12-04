"""将已授权的微软 TTS 封装模型还原到内存，供独立 CPU 实验使用。"""

from pathlib import Path

import numpy as np
import onnx
from google.protobuf.message import DecodeError


MAX_MODEL_BYTES = 256 * 1024 * 1024
MAX_HEADER_BYTES = 1024 * 1024
MAX_KEY_BYTES = 4096


def decode_model(data, license_key):
    """检查封装边界并使用调用者提供的授权串还原，绝不输出授权或明文文件。"""
    if not isinstance(license_key, str) or not license_key.startswith('Key:'):
        raise ValueError('模型授权必须使用 Key: 格式')
    key = license_key[4:].encode('utf-8')
    if not 1 <= len(key) <= MAX_KEY_BYTES:
        raise ValueError('模型授权长度无效')
    if not isinstance(data, bytes) or len(data) < 6 or len(data) > MAX_MODEL_BYTES:
        raise ValueError('模型封装长度无效')
    header_size = int.from_bytes(data[:4], 'little')
    if not 1 <= header_size <= MAX_HEADER_BYTES or 4 + header_size >= len(data):
        raise ValueError('模型封装头长度无效')
    payload = np.frombuffer(data, dtype=np.uint8, offset=4 + header_size)
    key_data = np.frombuffer(key, dtype=np.uint8)
    decoded = np.bitwise_xor(payload, np.resize(key_data, payload.size)).tobytes()
    try:
        model = onnx.load_model_from_string(decoded)
    except (DecodeError, ValueError) as error:
        raise ValueError('模型格式或授权无效') from error
    # 微软原始模型包含自定义算子且未声明 domain，因此不能直接运行完整 ONNX checker。
    if model.ir_version <= 0 or not model.graph.node or not model.graph.input or not model.graph.output:
        raise ValueError('模型格式或授权无效')
    return decoded


def load_model(path, license_key):
    """限制读取尺寸；还原结果只作为字节返回给推理运行时。"""
    path = Path(path)
    if not path.is_file() or not 6 <= path.stat().st_size <= MAX_MODEL_BYTES:
        raise ValueError('模型文件不存在或尺寸无效')
    return decode_model(path.read_bytes(), license_key)
