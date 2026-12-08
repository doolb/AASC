"""在内存中执行编码器，兼容 Windows MLAS 的 u8s8 成对饱和语义。"""

import copy

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper


def saturating_matmul(a, b, a_zero_point=0, b_zero_point=0):
    """先饱和原始字节乘积对，再做 int32 累加和零点补偿。

    零点不能在相乘前扣除，否则会改变 pmaddubsw 的饱和位置。
    奇数 K 的末项相当于追加一个原始零字节；补偿仍只计真实 K。
    使用稀疏溢出修正，避免长文本产生 M×K×N 的大临时数组。
    """
    a, b = np.asarray(a), np.asarray(b)
    if a.dtype != np.uint8 or b.dtype != np.int8 or a.ndim < 1 or b.ndim != 2:
        raise ValueError('饱和矩阵乘法需要 uint8 激活及二维 int8 权重')
    if a.shape[-1] != b.shape[0]:
        raise ValueError('饱和矩阵乘法的 K 维不匹配')
    return _SaturatingWeights(b).matmul(a, a_zero_point, b_zero_point)


class _SaturatingWeights:
    """预计算可能溢出的权重对，只对这些位置修正普通 int32 GEMM。

    uint8 最大值为 255；权重对的正数和不超过 128、负数和不低于
    -128 时绝不饱和。当前模型每矩阵仅有 0～32 个可能溢出的位置，
    因此无需构造完整的 M×K×N 乘积数组，结果仍与逐对截断完全相同。
    """

    def __init__(self, weights):
        self.weights = np.ascontiguousarray(weights, dtype=np.int32)
        self.k, self.n = self.weights.shape
        self.transposed = np.ascontiguousarray(self.weights.T)
        self.sums = self.weights.sum(axis=0, dtype=np.int32)
        even = self.k // 2 * 2
        pairs = self.weights[:even:2] + self.weights[1:even:2]
        self.pair, self.column = np.nonzero((pairs > 128) | (pairs < -128))
        self.left = self.weights[self.pair * 2, self.column]
        self.right = self.weights[self.pair * 2 + 1, self.column]

    def matmul(self, a, a_zero_point=0, b_zero_point=0):
        a = np.asarray(a)
        if a.dtype != np.uint8 or a.shape[-1] != self.k:
            raise ValueError('饱和矩阵乘法激活类型或维度无效')
        rows = a.reshape(-1, self.k).astype(np.int32)
        # 连续的 K 轴让 NumPy 使用向量化整数归约，避免整数 matmul 的跨行访问。
        result = np.einsum('mk,nk->mn', rows, self.transposed, dtype=np.int32)
        if self.pair.size:
            # 按行分块限制工作内存；同一输出列可能包含多个溢出对，必须累加修正。
            block = max(1, 1048576 // self.pair.size)
            for start in range(0, len(rows), block):
                part = rows[start:start + block]
                pairs = part[:, self.pair * 2] * self.left + part[:, self.pair * 2 + 1] * self.right
                overflow = pairs - np.clip(pairs, -32768, 32767)
                np.add.at(result[start:start + block], (np.arange(len(part))[:, None], self.column), -overflow)
        az, bz = np.asarray(a_zero_point, dtype=np.int32), np.asarray(b_zero_point, dtype=np.int32)
        result -= az * self.sums
        result -= rows.sum(axis=1, keepdims=True, dtype=np.int32) * bz
        result += np.int32(self.k) * az * bz
        return result.reshape(a.shape[:-1] + (self.n,))


def _quantize(value):
    """按 ORT LSTM 的整块动态范围、float32 除法和偶数舍入量化。"""
    value = np.asarray(value, dtype=np.float32)
    low, high = min(value.min(), np.float32(0)), max(value.max(), np.float32(0))
    scale = np.float32((high - low) / np.float32(255)) if high != low else np.float32(1)
    zero = np.uint8(np.clip(np.rint(-low / scale), 0, 255))
    quantized = np.clip(np.rint(value / scale) + np.float32(zero), 0, 255).astype(np.uint8)
    return quantized, scale, zero


def _make_session(model, options=None):
    if options is None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.log_severity_level = 3
    return ort.InferenceSession(model.SerializeToString(), sess_options=options,
                                providers=['CPUExecutionProvider'])


def _gate_session(hidden):
    """复用 ORT 的 MLAS Sigmoid/Tanh，避免 NumPy 激活误差被下步量化放大。"""
    nodes = [helper.make_node('Add', ['gates', 'bias'], ['biased']),
             helper.make_node('Split', ['biased'], ['i', 'o', 'f', 'g'], axis=1),
             helper.make_node('Sigmoid', ['i'], ['si']),
             helper.make_node('Sigmoid', ['o'], ['so']),
             helper.make_node('Sigmoid', ['f'], ['sf']),
             helper.make_node('Tanh', ['g'], ['tg']),
             helper.make_node('Mul', ['sf', 'cell'], ['fc']),
             helper.make_node('Mul', ['si', 'tg'], ['ig']),
             helper.make_node('Add', ['fc', 'ig'], ['new_cell']),
             helper.make_node('Tanh', ['new_cell'], ['tc']),
             helper.make_node('Mul', ['so', 'tc'], ['new_hidden'])]
    info = lambda name, width: helper.make_tensor_value_info(name, TensorProto.FLOAT, [None, width])
    graph = helper.make_graph(nodes, 'win_sat_gates',
                              [info('gates', hidden * 4), info('bias', hidden * 4), info('cell', hidden)],
                              [info('new_hidden', hidden), info('new_cell', hidden)])
    return _make_session(helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8))


class _QuantizedLSTM:
    """当前编码器使用的双向 IOFC LSTM；不支持的属性显式拒绝。"""

    def __init__(self, node, weights, gate_sessions):
        attrs = {a.name: helper.get_attribute_value(a) for a in node.attribute}
        if (attrs.get('direction') != b'bidirectional' or attrs.get('input_forget', 0)
                or set(attrs) - {'direction', 'hidden_size', 'input_forget'}
                or node.input[4] or node.input[7]):
            raise ValueError('不支持的编码器量化 LSTM 结构')
        self.node = node
        self.hidden = int(attrs['hidden_size'])
        self.w, self.r = (weights[node.input[i]] for i in (1, 2))
        if self.w.dtype != np.int8 or self.r.dtype != np.int8:
            raise ValueError('编码器 LSTM 权重必须为 int8')
        self.w = [_SaturatingWeights(w) for w in self.w]
        self.r = [_SaturatingWeights(r) for r in self.r]
        bias = weights[node.input[3]]
        self.bias = bias[:, :4 * self.hidden] + bias[:, 4 * self.hidden:]
        self.ws, self.wz, self.rs, self.rz = (weights[node.input[i]] for i in (8, 9, 10, 11))
        if self.hidden not in gate_sessions:
            gate_sessions[self.hidden] = _gate_session(self.hidden)
        self.gates = gate_sessions[self.hidden]

    def run(self, values):
        x, h0, c0 = (values[self.node.input[i]] for i in (0, 5, 6))
        length, batch, _ = x.shape
        outputs = np.empty((length, 2, batch, self.hidden), dtype=np.float32)
        final_h, final_c = np.empty_like(h0), np.empty_like(c0)
        qx, scale, zero = _quantize(x)
        for direction in range(2):
            projected = self.w[direction].matmul(qx, zero, self.wz[direction]).astype(np.float32)
            projected *= scale * self.ws[direction]
            hidden, cell = h0[direction].copy(), c0[direction].copy()
            steps = range(length) if direction == 0 else range(length - 1, -1, -1)
            for step in steps:
                qh, hs, hz = _quantize(hidden)
                recurrent = self.r[direction].matmul(qh, hz, self.rz[direction]).astype(np.float32)
                recurrent *= hs * self.rs[direction]
                gates = projected[step] + recurrent
                hidden, cell = self.gates.run(None, {'gates': gates, 'bias': self.bias[direction:direction + 1],
                                                     'cell': cell})
                outputs[step, direction] = hidden
            final_h[direction], final_c[direction] = hidden, cell
        return outputs, final_h, final_c


class _IntegerMatMul:
    """兼容同图中使用常量 int8 权重的其他 u8s8 MatMulInteger。"""

    def __init__(self, node, weights):
        self.node, self.constants = node, weights
        self.weights = _SaturatingWeights(weights[node.input[1]])

    def run(self, values):
        def get(index):
            if len(self.node.input) <= index or not self.node.input[index]:
                return 0
            name = self.node.input[index]
            return self.constants[name] if name in self.constants else values[name]
        return [self.weights.matmul(get(0), get(2), get(3))]


def _dependencies(nodes):
    """包含 If 等子图捕获的外层变量，防止切分时遗漏隐式输入。"""
    needed, defined = set(), set()
    for node in nodes:
        needed.update(name for name in node.input if name)
        defined.update(node.output)
        for attr in node.attribute:
            if attr.type == onnx.AttributeProto.GRAPH:
                local = {x.name for x in attr.g.input} | {x.name for x in attr.g.initializer}
                needed.update(_dependencies(attr.g.node) - local)
    return needed - defined


class WinSatEncoder:
    """ORT run(output_names, input_feed, run_options=None) 兼容的编码器。

    四个量化 LSTM 作为切分边界；卷积及 uint8×uint8 节点继续交给 ORT。
    所有模型切分及权重转换均在内存中进行，不保存解密模型或授权。
    """

    def __init__(self, model, sess_options=None):
        model = onnx.load_model_from_string(model) if isinstance(model, bytes) else onnx.load(str(model))
        weights = {x.name: numpy_helper.to_array(x) for x in model.graph.initializer}
        # 显式补足 contrib LSTM 的形状，供标准 ONNX 形状推导建立切分接口。
        for node in model.graph.node:
            if node.op_type == 'DynamicQuantizeLSTM':
                h = next(a.i for a in node.attribute if a.name == 'hidden_size')
                for name, shape in zip(node.output, ([None, 2, 1, h], [2, 1, h], [2, 1, h])):
                    model.graph.value_info.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, shape))
        model = onnx.shape_inference.infer_shapes(model)
        infos = {x.name: x for x in (*model.graph.input, *model.graph.value_info, *model.graph.output)}
        self._inputs, self._outputs = list(model.graph.input), list(model.graph.output)
        self.parts, pending, gates = [], [], {}
        nodes = list(model.graph.node)

        def flush(later):
            if not pending:
                return
            produced = {x for node in pending for x in node.output}
            required = _dependencies(later) | {x.name for x in self._outputs}
            out = sorted(produced & required)
            external = sorted(_dependencies(pending) - weights.keys())
            used = _dependencies(pending) & weights.keys()
            graph = helper.make_graph(pending, 'win_sat_encoder_part', [copy.deepcopy(infos[x]) for x in external],
                                      [copy.deepcopy(infos[x]) for x in out],
                                      [copy.deepcopy(x) for x in model.graph.initializer if x.name in used])
            part = helper.make_model(graph, opset_imports=list(model.opset_import), ir_version=model.ir_version)
            session = _make_session(part, sess_options)
            self.parts.append((session, external, out))
            pending.clear()

        for index, node in enumerate(nodes):
            signed_matmul = (node.op_type == 'MatMulInteger' and node.input[1] in weights
                             and weights[node.input[1]].dtype == np.int8)
            if node.op_type != 'DynamicQuantizeLSTM' and not signed_matmul:
                pending.append(copy.deepcopy(node))
                continue
            flush(nodes[index:])
            operation = _IntegerMatMul(node, weights) if signed_matmul else _QuantizedLSTM(node, weights, gates)
            self.parts.append((operation, None, list(node.output)))
        flush([])

    def run(self, output_names, input_feed, run_options=None):
        values = dict(input_feed)
        for session, names, outputs in self.parts:
            result = (session.run(values) if names is None else
                      session.run(outputs, {name: values[name] for name in names}, run_options))
            values.update(zip(outputs, result))
        return [values[name] for name in (output_names or [x.name for x in self._outputs])]
