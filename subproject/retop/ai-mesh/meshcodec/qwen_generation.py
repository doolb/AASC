"""Qwen v2阶段条件连续生成；完整槽位不截断，原解码器决定实际有效顶点。"""

from dataclasses import asdict, dataclass
import math

import torch
from torch import nn
from torch.nn import functional as F

from .qwen_mesh import QwenMeshConfig, QwenMeshModel


@dataclass(frozen=True)
class GenerationConfig(QwenMeshConfig):
    max_sequence_length: int = 4608
    lora_rank: int = 8
    slots: int = 4096
    latent_mean: float = 0.077544
    latent_std: float = 1.596329
    padding_weight: float = 0.5
    min_log_std: float = -3.0
    max_log_std: float = 2.0
    gradient_checkpointing: bool = True
    count_loss_weight: float = 0.25
    history_rollout_steps: int = 16

    def __post_init__(self):
        super().__post_init__()
        if type(self.slots) is not int or self.slots < 1 or self.max_sequence_length <= self.slots:
            raise ValueError("完整槽位及文本上下文配置无效")
        values = [self.latent_mean, self.latent_std, self.padding_weight,
                  self.min_log_std, self.max_log_std, self.count_loss_weight]
        if not all(math.isfinite(x) for x in values):
            raise ValueError("生成配置必须有限")
        if (self.latent_std <= 0 or not 0 < self.padding_weight <= 1
                or self.min_log_std >= self.max_log_std or self.count_loss_weight <= 0):
            raise ValueError("生成尺度和损失权重无效")
        if type(self.history_rollout_steps) is not int or self.history_rollout_steps < 0:
            raise ValueError("自反馈步数必须为非负整数")


class QwenGeometryGenerator(QwenMeshModel):
    """文本预测数量，阶段条件控制生成；不兼容v1增量，旧权重不自动迁移。"""

    def __init__(self, language_model, tokenizer, identity, codec_id, config=None):
        super().__init__(language_model, tokenizer, identity, codec_id, config or GenerationConfig())
        del self.bridge
        embedding = language_model.get_input_embeddings().weight
        hidden, device = embedding.shape[1], embedding.device
        self.feedback = nn.Linear(self.config.geometry_width, hidden, device=device)
        self.start = nn.Parameter(torch.empty(1, hidden, device=device))
        self.padding_start = nn.Parameter(torch.empty(1, hidden, device=device))
        nn.init.normal_(self.start, std=0.02)
        nn.init.normal_(self.padding_start, std=0.02)
        self.output = nn.Sequential(nn.Linear(hidden, 256), nn.SiLU(),
                                   nn.Linear(256, self.config.geometry_width * 2)).to(device)
        self.count_head = nn.Linear(hidden, self.config.slots, device=device)
        self.stage_projection = nn.Linear(6, hidden, bias=False, device=device)
        self.stage_output = nn.Linear(6, self.config.geometry_width * 2, bias=False, device=device)
        for param in self.parameters():
            if param.requires_grad:
                param.data = param.data.float()
        nn.init.normal_(self.output[-1].weight, std=0.002)
        nn.init.zeros_(self.output[-1].bias)
        nn.init.normal_(self.count_head.weight, std=0.002)
        nn.init.zeros_(self.count_head.bias)
        nn.init.normal_(self.stage_projection.weight, std=0.02)
        nn.init.zeros_(self.stage_output.weight)
        if self.config.gradient_checkpointing:
            language_model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})

    def train(self, mode=True):
        nn.Module.train(self, mode)
        self.language_model.train(mode)
        return self

    def binding(self):
        return {"format": "qwen-meshvae-generation-v2", "language_model": self.identity,
                "codec_id": self.codec_id, "config": asdict(self.config),
                "lora_layers": sorted(self.lora_names), "prompt_format": "text-count-stage-full-latent-v2"}

    def text_embedding(self, prompt):
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("生成描述不能为空")
        text = self.tokenizer.apply_chat_template(
            [{"role": "user", "content": "根据描述生成三维网格：" + prompt}],
            tokenize=False, add_generation_prompt=True, enable_thinking=False)
        ids = self.tokenizer.encode(text, add_special_tokens=False)
        if len(ids) + self.config.slots > self.max_length:
            raise ValueError("完整几何加文字超过上下文，未截断")
        embedding = self.language_model.get_input_embeddings()
        return embedding(torch.tensor(ids, device=embedding.weight.device, dtype=torch.long))

    def normalize(self, latent):
        return (latent - self.config.latent_mean) / self.config.latent_std

    def validate_count(self, count):
        if type(count) is not int or not 1 <= count <= self.config.slots:
            raise ValueError("顶点数量必须为1到完整槽位数的整数，不是面数")
        return count

    def mask_count(self, mask):
        if mask.dtype != torch.bool or mask.shape != (self.config.slots,) or not mask.any():
            raise ValueError("有效槽位mask无效")
        count = int(mask.sum())
        expected = torch.arange(self.config.slots, device=mask.device) < count
        if not torch.equal(mask, expected):
            raise ValueError("mask必须为连续有效前缀，不能重排或截断")
        return count

    def stage_features(self, count):
        """当前槽位的条件不读取当前目标latent，推理与训练使用同一规则。"""
        self.validate_count(count)
        i = torch.arange(self.config.slots, device=self.start.device, dtype=torch.float32)
        return torch.stack((i / max(1, self.config.slots - 1),
            torch.full_like(i, math.log1p(count) / math.log1p(self.config.slots)),
            (i < count).float(), (i / max(1, count - 1)).clamp(0, 1),
            ((i - count) / max(1, self.config.slots - count - 1)).clamp(0, 1),
            ((i - count) / count).clamp(-1, 1)), dim=-1)

    def geometry_inputs(self, z, count, features):
        geometry = torch.cat((self.start, self.feedback(z[:-1])), dim=0)
        boundary = torch.arange(self.config.slots, device=z.device) == count
        geometry = torch.where(boundary[:, None], self.padding_start, geometry)
        return geometry + self.stage_projection(features)

    def next_input(self, z, slot, count, features, dtype):
        feedback = self.padding_start if slot == count else self.feedback(z)
        return (feedback + self.stage_projection(features[slot:slot + 1])).to(dtype)[None]

    def distribution(self, hidden, features):
        params = (self.output(hidden.float()) + self.stage_output(features)).float()
        mean, raw = params.chunk(2, dim=-1)
        log_std = self.config.min_log_std + torch.sigmoid(raw) * (
            self.config.max_log_std - self.config.min_log_std)
        return mean, log_std

    def _predict_normalized(self, z, prompt, count):
        text, features = self.text_embedding(prompt), self.stage_features(count)
        geometry = self.geometry_inputs(z, count, features)
        inputs = torch.cat((text, geometry.to(text.dtype)), dim=0)[None]
        result = self.language_model.model(inputs_embeds=inputs, use_cache=False)
        hidden = result.last_hidden_state[0]
        mean, log_std = self.distribution(hidden[len(text):], features)
        # 只取最后文本位置，不取任何几何位置，避免数量头看到监督答案。
        return mean, log_std, self.count_head(hidden[len(text) - 1].float())

    def predict(self, latent, prompt, vertex_count):
        if latent.shape != (self.config.slots, self.config.geometry_width) or not torch.isfinite(latent).all():
            raise ValueError("目标latent必须是完整有限槽位")
        z = self.normalize(latent.to(self.start.device, torch.float32))
        return self._predict_normalized(z, prompt, self.validate_count(vertex_count))[:2]

    @torch.no_grad()
    def rollout_history(self, z, prompt, count):
        """短片段真实自反馈，作为最终前向的历史；采样支路不构建梯度图。"""
        length = min(self.config.history_rollout_steps, self.config.slots)
        if length == 0:
            return z
        was_training = self.training
        try:
            self.eval()
            candidates = [0, max(0, count - length // 2),
                          int(torch.randint(max(1, self.config.slots - length + 1), (1,)))]
            begin = min(candidates[int(torch.randint(3, (1,)))], self.config.slots - length)
            text, features = self.text_embedding(prompt), self.stage_features(count)
            geometry = self.geometry_inputs(z, count, features)
            inputs = torch.cat((text, geometry[:begin + 1].to(text.dtype)), dim=0)[None]
            cache, history = None, z.clone()
            for slot in range(begin, begin + length):
                result = self.language_model.model(inputs_embeds=inputs, past_key_values=cache, use_cache=True)
                mean, _ = self.distribution(result.last_hidden_state[:, -1], features[slot:slot + 1])
                history[slot] = mean[0].float()
                cache = result.past_key_values
                if cache is None or not torch.isfinite(mean).all():
                    raise RuntimeError("自反馈历史缓存缺失或预测非有限")
                if slot + 1 < begin + length:
                    inputs = self.next_input(mean, slot + 1, count, features, text.dtype)
            return history
        finally:
            self.train(was_training)
            # 外层AMP会缓存no_grad分支产生的权重转换；主前向若复用它们，
            # 梯度检查点重算时的计算图将不一致，因此在模式边界清空转换缓存。
            torch.clear_autocast_cache()

    def forward(self, latent, mask, prompt):
        count = self.mask_count(mask)
        if latent.shape != (self.config.slots, self.config.geometry_width) or not torch.isfinite(latent).all():
            raise ValueError("目标latent必须是完整有限槽位")
        target = self.normalize(latent.to(self.start.device, torch.float32))
        history = self.rollout_history(target, prompt, count) if self.training else target
        mean, log_std, count_logits = self._predict_normalized(history, prompt, count)
        valid = mask.to(mean.device)
        nll = (0.5 * ((target - mean) * torch.exp(-log_std)).square() + log_std
               + 0.5 * math.log(2 * math.pi)).mean(-1)
        mse = (target - mean).square().mean(-1)
        valid_nll = nll[valid].mean()
        pad_nll = nll[~valid].mean() if (~valid).any() else nll.sum() * 0
        count_loss = F.cross_entropy(count_logits[None], torch.tensor([count - 1], device=mean.device))
        loss = valid_nll + self.config.padding_weight * pad_nll + self.config.count_loss_weight * count_loss
        return {"loss": loss, "valid_nll": valid_nll, "padding_nll": pad_nll,
                "valid_mse": mse[valid].mean(), "padding_mse": mse[~valid].mean()
                if (~valid).any() else mse.sum() * 0, "count_loss": count_loss,
                "count_error": (count_logits.argmax() + 1 - count).abs().float()}

    @torch.no_grad()
    def sample_with_count(self, prompt, temperature=0.0, seed=42, use_cache=True, vertex_count=None):
        if not math.isfinite(temperature) or temperature < 0:
            raise ValueError("temperature必须为非负有限数")
        if vertex_count is not None:
            self.validate_count(vertex_count)
        self.eval()
        text = self.text_embedding(prompt)
        prefix = self.language_model.model(inputs_embeds=text[None], use_cache=use_cache)
        logits = self.count_head(prefix.last_hidden_state[:, -1].float())
        predicted_count = int(logits.argmax()) + 1
        count = predicted_count if vertex_count is None else vertex_count
        features = self.stage_features(count)
        first = (self.start + self.stage_projection(features[:1])).to(text.dtype)[None]
        cache = prefix.past_key_values if use_cache else None
        inputs = first if use_cache else torch.cat((text[None], first), dim=1)
        rng = torch.Generator(device=text.device).manual_seed(seed)
        generated = []
        for slot in range(self.config.slots):
            result = self.language_model.model(inputs_embeds=inputs, past_key_values=cache, use_cache=use_cache)
            mean, log_std = self.distribution(result.last_hidden_state[:, -1], features[slot:slot + 1])
            noise = torch.randn(mean.shape, device=mean.device, generator=rng)
            z = mean + temperature * log_std.exp() * noise
            if not torch.isfinite(z).all():
                raise ValueError("自由生成出现非有限latent")
            generated.append(z[0])
            cache = result.past_key_values if use_cache else None
            if use_cache and cache is None:
                raise RuntimeError("语言骨干没有返回KV缓存")
            if slot + 1 < self.config.slots:
                following = self.next_input(z, slot + 1, count, features, text.dtype)
                inputs = following if use_cache else torch.cat((inputs, following), 1)
        latent = torch.stack(generated) * self.config.latent_std + self.config.latent_mean
        return latent, {"predicted_vertex_count": predicted_count, "condition_vertex_count": count,
                        "count_source": "text_prediction" if vertex_count is None else "explicit_user"}

    def sample(self, prompt, temperature=0.0, seed=42, use_cache=True, vertex_count=None):
        return self.sample_with_count(prompt, temperature, seed, use_cache, vertex_count)[0]
