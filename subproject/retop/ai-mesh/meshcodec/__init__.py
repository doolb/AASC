"""纯三维三角面编解码研究原型；不包含预训练模型。"""

__all__ = ["CodecConfig", "MeshCodec"]


def __getattr__(name):
    """按需加载训练依赖，使独立几何后处理不必导入PyTorch。"""
    if name == "CodecConfig":
        from .config import CodecConfig
        return CodecConfig
    if name == "MeshCodec":
        from .model import MeshCodec
        return MeshCodec
    raise AttributeError(f"模块{__name__}没有属性{name}")
