"""受控样例的流式算子研究实现，不作为生产 TTS 内核。"""

import numpy as np


class _Sequence:
    """累积一维流以便按全量卷积复算；该研究实现有 O(n²) 时间成本。"""

    def __init__(self):
        self.data = None
        self.emitted = 0
        self.finished = False

    def append(self, value, control):
        value = np.asarray(value, dtype=np.float32)
        if value.ndim != 3 or value.shape[-1] == 0:
            raise ValueError('需要非空 [batch, channels, time] 张量')
        if control not in (0, 1, 2):
            raise ValueError('控制值必须是 0、1 或 2')
        if control == 0:
            self.data, self.emitted, self.finished = None, 0, False
        if self.finished or (self.data is None and control == 1):
            raise ValueError('需要先开始新的流')
        if self.data is not None and self.data.shape[:2] != value.shape[:2]:
            raise ValueError('流的 batch 和通道数不能改变')
        self.data = value.copy() if self.data is None else np.concatenate((self.data, value), axis=-1)
        self.finished = control == 2
        return self.data

    def take(self, full):
        if full.shape[-1] < self.emitted:
            raise ValueError('输出长度倒退')
        result = full[..., self.emitted:].copy()
        self.emitted = full.shape[-1]
        return result


class StreamingConv:
    """一维分组卷积：末段之前不输出依赖未来样本或右填充的结果。"""

    def __init__(self, weights, bias=None, *, pads=(0, 0), stride=1, dilation=1, groups=1, backend='numpy',
                 session_factory=None, session_name='decoder.conv'):
        self.weights = np.asarray(weights, dtype=np.float32)
        self.bias = None if bias is None else np.asarray(bias, dtype=np.float32)
        self.left, self.right = pads
        self.stride, self.dilation, self.groups = stride, dilation, groups
        if backend not in ('numpy', 'onnxruntime'):
            raise ValueError('不支持的卷积后端')
        self.backend, self.session = backend, None
        if (self.weights.ndim != 3 or min(self.weights.shape) < 1 or min(pads) < 0 or
                min(stride, dilation, groups) < 1 or self.weights.shape[0] % groups or
                (self.bias is not None and self.bias.shape != (self.weights.shape[0],))):
            raise ValueError('卷积参数无效')
        self.reset()
        if backend == 'onnxruntime':
            # 卷积在补齐上下文后使用 ORT CPU 内核，保持与微软运行库相同的浮点累加顺序。
            import onnxruntime as ort
            from onnx import TensorProto, helper, numpy_helper
            initializers = [numpy_helper.from_array(self.weights.copy(), 'weights')]
            inputs = ['x', 'weights']
            if self.bias is not None:
                initializers.append(numpy_helper.from_array(self.bias.copy(), 'bias'))
                inputs.append('bias')
            node = helper.make_node('Conv', inputs, ['out'], pads=[0, 0], strides=[stride],
                                    dilations=[dilation], group=groups)
            graph = helper.make_graph([node], 'streaming_conv',
                                      [helper.make_tensor_value_info('x', TensorProto.FLOAT, [None, None, None])],
                                      [helper.make_tensor_value_info('out', TensorProto.FLOAT, None)], initializers)
            model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8)
            if session_factory is not None:
                self.session = session_factory(model.SerializeToString(), session_name)
            else:
                options = ort.SessionOptions()
                options.intra_op_num_threads = 1
                self.session = ort.InferenceSession(model.SerializeToString(), sess_options=options,
                                                    providers=['CPUExecutionProvider'])

    def run(self, value, control):
        # 仅保留下一输出窗口所需的 padded 尾部上下文，避免每段重算全部历史。
        value = np.asarray(value, dtype=np.float32)
        if value.ndim != 3 or value.shape[-1] == 0:
            raise ValueError('需要非空 [batch, channels, time] 张量')
        if control not in (0, 1, 2):
            raise ValueError('控制值必须是 0、1 或 2')
        out_channels, in_per_group, kernel = self.weights.shape
        if value.shape[1] != in_per_group * self.groups:
            raise ValueError('输入通道和分组不匹配')
        if control == 0:
            self.reset()
        if self._finished or (self._buf is None and control == 1):
            raise ValueError('需要先开始新的流')
        batch, channels = value.shape[:2]
        if self._buf is None:
            self._shape_bc = (batch, channels)
            self._buf = np.zeros((batch, channels, self.left), dtype=np.float32)
            self._buf_start = 0
            self._next_pos = 0
        elif (batch, channels) != self._shape_bc:
            raise ValueError('流的 batch 和通道数不能改变')

        parts = [self._buf, value]
        if control == 2 and self.right > 0:
            parts.append(np.zeros((batch, channels, self.right), dtype=np.float32))
        work = parts[1] if len(parts) == 2 and parts[0].shape[-1] == 0 else np.concatenate(parts, axis=-1)

        effective = (kernel - 1) * self.dilation + 1
        rel_start = self._next_pos - self._buf_start
        avail = work.shape[-1] - rel_start
        if avail >= effective:
            count = (avail - effective) // self.stride + 1
            slice_end = rel_start + (count - 1) * self.stride + effective
            sub = np.ascontiguousarray(work[:, :, rel_start:slice_end])
            if self.session is not None:
                output = self.session.run(None, {'x': sub})[0]
            else:
                windows = np.lib.stride_tricks.sliding_window_view(sub, effective, axis=2)
                windows = windows[:, :, ::self.stride, ::self.dilation][:, :, :count, :]
                output = np.zeros((batch, out_channels, count), dtype=np.float32)
                out_per_group = out_channels // self.groups
                for group in range(self.groups):
                    src = slice(group * in_per_group, (group + 1) * in_per_group)
                    dst = slice(group * out_per_group, (group + 1) * out_per_group)
                    output[:, dst, :] = np.einsum('bcik,ock->boi', windows[:, src], self.weights[dst])
                if self.bias is not None:
                    output += self.bias[None, :, None]
            self._next_pos += count * self.stride
        else:
            output = np.zeros((batch, out_channels, 0), dtype=np.float32)

        if control == 2:
            self._buf = np.empty((batch, channels, 0), dtype=np.float32)
            self._buf_start = self._next_pos
            self._finished = True
        else:
            keep_from = self._next_pos - self._buf_start
            if keep_from <= work.shape[-1]:
                self._buf = work[:, :, keep_from:].copy()
                self._buf_start = self._next_pos
            else:
                self._buf = np.empty((batch, channels, 0), dtype=np.float32)
                self._buf_start = self._buf_start + work.shape[-1]
        return output

    def reset(self):
        """独立请求之间不能沿用上一段流的缓存或结束标记。"""
        self._buf = None
        self._buf_start = 0
        self._next_pos = 0
        self._shape_bc = None
        self._finished = False


class StreamingConvTranspose:
    """一维转置卷积：只输出后续输入无法再修改的位置。"""

    def __init__(self, weights, bias=None, *, pads=(0, 0), stride=1, dilation=1, groups=1, output_padding=0):
        self.weights = np.asarray(weights, dtype=np.float32)
        self.bias = None if bias is None else np.asarray(bias, dtype=np.float32)
        self.left, self.right = pads
        self.stride, self.dilation, self.groups, self.output_padding = stride, dilation, groups, output_padding
        if (self.weights.ndim != 3 or min(self.weights.shape) < 1 or min(pads) < 0 or
                min(stride, dilation, groups) < 1 or self.weights.shape[0] % groups or
                output_padding < 0 or output_padding >= stride or
                (self.bias is not None and self.bias.shape != (self.weights.shape[1] * groups,))):
            raise ValueError('转置卷积参数无效')
        self.state = _Sequence()

    def run(self, value, control):
        x = self.state.append(value, control)
        in_channels, out_per_group, kernel = self.weights.shape
        if x.shape[1] != in_channels:
            raise ValueError('输入通道和权重不匹配')
        final_length = ((x.shape[-1] - 1) * self.stride - self.left - self.right +
                        (kernel - 1) * self.dilation + self.output_padding + 1)
        count = max(0, final_length if control == 2 else x.shape[-1] * self.stride - self.left)
        output = np.zeros((x.shape[0], out_per_group * self.groups, count), dtype=np.float32)
        in_per_group = in_channels // self.groups
        for group in range(self.groups):
            src = slice(group * in_per_group, (group + 1) * in_per_group)
            dst = slice(group * out_per_group, (group + 1) * out_per_group)
            for kernel_index in range(kernel):
                positions = np.arange(x.shape[-1]) * self.stride - self.left + kernel_index * self.dilation
                valid = (positions >= 0) & (positions < count)
                if np.any(valid):
                    values = np.einsum('bct,co->bot', x[:, src, :][:, :, valid], self.weights[src, :, kernel_index])
                    output[:, dst, positions[valid]] += values
        if self.bias is not None:
            output += self.bias[None, :, None]
        return self.state.take(output)


class StreamingPad:
    """时间轴左边只在流起始填充，右边只在流结束时填充。"""

    def __init__(self, left, right, *, mode='constant', value=0):
        if min(left, right) < 0 or mode not in ('constant', 'edge', 'reflect'):
            raise ValueError('填充参数无效')
        self.left, self.right, self.mode, self.value = left, right, mode, value
        self.state = _Sequence()

    def run(self, value, control):
        x = self.state.append(value, control)
        if self.mode == 'reflect' and x.shape[-1] <= self.left:
            if control == 2:
                raise ValueError('反射填充要求足够的输入样本')
            return np.empty((*x.shape[:2], 0), dtype=x.dtype)
        kwargs = {'constant_values': self.value} if self.mode == 'constant' else {}
        padded = np.pad(x, ((0, 0), (0, 0), (self.left, self.right if control == 2 else 0)),
                        mode=self.mode, **kwargs)
        return self.state.take(padded)


class StreamingAdd:
    """两个时间流独立排队，只输出两侧都已经到达的样本。"""

    def __init__(self, *, axis=-1):
        self.axis = axis
        self.left = self.right = None

    def run(self, left, right):
        left, right = np.asarray(left, dtype=np.float32), np.asarray(right, dtype=np.float32)
        # 微软 DLL 在低维偏置向量场景下使用普通广播，不将该向量当成流。
        if (left.ndim == 1 and right.ndim == 3) or (left.ndim == 3 and right.ndim == 1):
            if self.left is not None or self.right is not None:
                raise ValueError('已有流式缓存时不能切换为偏置广播')
            return left + right
        if left.ndim != 3 or right.ndim != 3 or not -3 <= self.axis < 3:
            raise ValueError('需要非时间轴形状相同的三维张量')
        left, right = np.moveaxis(left, self.axis, -1), np.moveaxis(right, self.axis, -1)
        if left.shape[:2] != right.shape[:2]:
            raise ValueError('需要非时间轴形状相同的三维张量')
        self.left = left.copy() if self.left is None else np.concatenate((self.left, left), axis=-1)
        self.right = right.copy() if self.right is None else np.concatenate((self.right, right), axis=-1)
        count = min(self.left.shape[-1], self.right.shape[-1])
        output = self.left[..., :count] + self.right[..., :count]
        self.left, self.right = self.left[..., count:].copy(), self.right[..., count:].copy()
        return np.moveaxis(output, -1, self.axis)
