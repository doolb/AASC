"""模型结构与推理契约；配置错误必须显式失败。"""

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class CodecConfig:
    width: int = 128
    heads: int = 4
    global_capacity: int = 1024
    global_counts: tuple[int, ...] = (64, 128, 256, 512, 1024)
    default_global_count: int = 256
    mesh_latent_count: int = 32
    block_size: int = 1024
    attention_mode: str = "latent_global"
    exact_token_limit: int = 4096
    max_vertices: int = 256
    max_faces: int = 512
    encoder_layers: int = 0
    decoder_layers: int = 0
    ffn_ratio: int = 4
    categories: tuple[str, ...] = ("human", "animal", "furniture", "object", "equipment", "vehicle", "machine")
    parts: tuple[str, ...] = ("body", "joint", "face", "thin_structure", "other")

    def __post_init__(self):
        integer_fields = ("width", "heads", "global_capacity", "default_global_count", "mesh_latent_count",
                          "block_size", "exact_token_limit", "max_vertices", "max_faces", "ffn_ratio")
        for name in integer_fields:
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError(f"{name} 必须为正整数")
        for name in ("encoder_layers", "decoder_layers"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 0:
                raise ValueError(f"{name} 必须为非负整数")
        if self.width % self.heads or self.max_vertices < 3:
            raise ValueError("width 必须整除 heads，max_vertices 至少为 3")
        if not self.global_counts or len(set(self.global_counts)) != len(self.global_counts):
            raise ValueError("global_counts 不得为空或重复")
        if any(type(n) is not int or not 0 < n <= self.global_capacity for n in self.global_counts):
            raise ValueError("global_counts 超出 query bank 容量")
        if self.default_global_count not in self.global_counts:
            raise ValueError("默认全局 token 数不在支持清单内")
        if self.attention_mode not in {"latent_global", "exact_global"}:
            raise ValueError("未知 attention_mode")
        for labels in (self.categories, self.parts):
            if not labels or len(set(labels)) != len(labels) or any(not isinstance(s, str) or not s for s in labels):
                raise ValueError("类别与部位必须是非空、唯一的名称")

    def resolve_count(self, count=None):
        if self.attention_mode == "exact_global":
            if count is not None:
                raise ValueError("exact_global 不使用 global_count，请省略该参数")
            return None
        value = self.default_global_count if count is None else count
        if type(value) is not int or value not in self.global_counts:
            raise ValueError(f"不支持 global_count={value}；支持 {self.global_counts}")
        return value

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, data):
        values = dict(data)
        for key in ("global_counts", "categories", "parts"):
            if key in values:
                values[key] = tuple(values[key])
        return cls(**values)
