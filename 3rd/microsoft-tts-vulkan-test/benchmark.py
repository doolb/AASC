#!/usr/bin/env python3
"""使用真实微软 TTS 编码器输入比较 CPU 与 Vulkan WebGPU 推理。"""

import argparse
import collections
import json
import pathlib
import statistics
import sys
import time

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent


def load_inputs(directory):
    """严格检查真实输入的大小和数据类型，避免不完整捕获被当成成功。"""
    directory = pathlib.Path(directory).resolve()
    metadata = json.loads((directory / "inputs.json").read_text(encoding="utf-8"))
    width = metadata.get("width")
    if not isinstance(width, int) or isinstance(width, bool) or not 1 <= width <= 10000:
        raise ValueError("输入宽度必须是 1 到 10000 的整数")
    inputs = {}
    for name, dtype in (("inputs", "<i4"), ("speed_ratios", "<f4")):
        filename = metadata.get(name)
        if not isinstance(filename, str) or pathlib.Path(filename).name != filename:
            raise ValueError(f"输入文件名无效：{name}")
        file_path = (directory / filename).resolve()
        if file_path.parent != directory or not file_path.is_file():
            raise ValueError(f"输入文件不存在或不在输入目录内：{name}")
        data = np.fromfile(file_path, dtype=dtype)
        if data.size != width:
            raise ValueError(f"输入长度不匹配：{name}，期望 {width}，实际 {data.size}")
        inputs[name] = data.reshape(1, width)
    if not np.isfinite(inputs["speed_ratios"]).all():
        raise ValueError("语速输入包含非有限值")
    return inputs


def compare_outputs(cpu_outputs, gpu_outputs, rtol=1e-4, atol=1e-5):
    """检查所有输出的数量、形状、有限性及数值，不接受 NaN 相等。"""
    if len(cpu_outputs) != len(gpu_outputs):
        raise ValueError("CPU 与 GPU 输出数量不同")
    results = []
    for index, (cpu, gpu) in enumerate(zip(cpu_outputs, gpu_outputs)):
        if cpu.shape != gpu.shape:
            raise ValueError(f"输出 {index} 形状不一致：{cpu.shape} / {gpu.shape}")
        if not np.isfinite(cpu).all() or not np.isfinite(gpu).all():
            raise ValueError(f"输出 {index} 包含非有限值")
        delta = np.abs(cpu.astype(np.float64) - gpu.astype(np.float64))
        max_diff = float(np.max(delta)) if delta.size else 0.0
        if not np.allclose(cpu, gpu, rtol=rtol, atol=atol):
            raise ValueError(f"输出 {index} 超过误差容差，最大绝对误差 {max_diff}")
        results.append({"shape": list(cpu.shape), "max_abs_diff": max_diff})
    return results


def run_timed(session, inputs, repeats):
    """预热一次后记录每次推理时间，保留最后一次输出用于比对。"""
    session.run(None, inputs)
    durations = []
    outputs = None
    for _ in range(repeats):
        started = time.perf_counter()
        outputs = session.run(None, inputs)
        durations.append((time.perf_counter() - started) * 1000)
    return outputs, durations


def run(input_dir, repeats):
    import onnxruntime as ort
    import onnxruntime_ep_webgpu as webgpu

    inputs = load_inputs(input_dir)
    model = pathlib.Path(input_dir) / "model-001.bin"
    if not model.is_file():
        raise ValueError(f"缺少编码器模型：{model}")
    ort.register_execution_provider_library("aasc_webgpu", webgpu.get_library_path())
    devices = [
        device for device in ort.get_ep_devices()
        if device.ep_name == webgpu.get_ep_name() and device.device.type == ort.OrtHardwareDeviceType.GPU
    ]
    if not devices:
        raise RuntimeError("未发现 WebGPU 设备，不能运行 Vulkan 对比")
    cache = ROOT / ".cache"
    cache.mkdir(exist_ok=True)
    options = ort.SessionOptions()
    options.log_severity_level = 3
    options.enable_profiling = True
    options.profile_file_prefix = str(cache / "webgpu-profile")
    options.add_provider_for_devices([devices[0]], {})
    gpu = ort.InferenceSession(str(model), sess_options=options)
    cpu = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
    cpu_outputs, cpu_ms = run_timed(cpu, inputs, repeats)
    gpu_outputs, gpu_ms = run_timed(gpu, inputs, repeats)
    results = compare_outputs(cpu_outputs, gpu_outputs)
    profile_path = pathlib.Path(gpu.end_profiling())
    events = json.loads(profile_path.read_text(encoding="utf-8"))
    providers = collections.Counter(event.get("args", {}).get("provider") for event in events)
    providers.pop(None, None)
    if not providers.get("WebGpuExecutionProvider"):
        raise RuntimeError("profiling 未发现 GPU 节点，不能将测试标记为成功")
    return {
        "input_width": int(inputs["inputs"].shape[1]),
        "device_vendor_id": f"0x{devices[0].device.vendor_id:04x}",
        "device_id": f"0x{devices[0].device.device_id:04x}",
        "repeats": repeats,
        "cpu_ms_median": round(statistics.median(cpu_ms), 3),
        "webgpu_ms_median": round(statistics.median(gpu_ms), 3),
        "outputs": results,
        "provider_node_events": dict(providers),
        "profile": str(profile_path),
        "scope": "仅编码器；解码器、声码器和完整语音合成未验证",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", required=True, help="含 model-001.bin 和 inputs.json 的本地目录")
    parser.add_argument("--repeats", type=int, default=3, help="预热后重复次数，范围 1–100")
    args = parser.parse_args()
    if not 1 <= args.repeats <= 100:
        parser.error("--repeats 必须在 1 到 100 之间")
    try:
        print(json.dumps(run(args.input_dir, args.repeats), ensure_ascii=False, indent=2))
    except (ValueError, OSError, ImportError, RuntimeError) as error:
        print(f"测试失败：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
