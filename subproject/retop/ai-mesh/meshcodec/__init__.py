"""纯三维三角面编解码研究原型；不包含预训练模型。"""

from .config import CodecConfig
from .model import MeshCodec

__all__ = ["CodecConfig", "MeshCodec"]
