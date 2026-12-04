"""为独立 TTS 实验创建 GPU 优先或单线程 CPU 会话，并统计实际执行位置。"""

import collections
import json
import pathlib
import tempfile

import onnxruntime as ort


class SessionBackend:
    """每个子图使用独立会话；记录实际执行节点，而不是根据配置推测 GPU 使用情况。"""

    def __init__(self, mode, cache):
        if mode not in ('cpu', 'vulkan'):
            raise ValueError('后端必须是 cpu 或 vulkan')
        self.mode = mode
        self.sessions = []
        pathlib.Path(cache).mkdir(parents=True, exist_ok=True)
        self.profile_dir = pathlib.Path(tempfile.mkdtemp(prefix=f'{mode}-profile-', dir=cache))
        self.device = None
        if mode == 'vulkan':
            import onnxruntime_ep_webgpu as webgpu

            devices = [d for d in ort.get_ep_devices() if d.ep_name == webgpu.get_ep_name()]
            if not devices:
                ort.register_execution_provider_library('aasc_tts_webgpu', webgpu.get_library_path())
                devices = [d for d in ort.get_ep_devices() if d.ep_name == webgpu.get_ep_name()]
            devices = [d for d in devices if d.device.type == ort.OrtHardwareDeviceType.GPU]
            if not devices:
                raise RuntimeError('没有发现 WebGPU GPU 设备，不能运行 Vulkan 测试')
            self.device = devices[0]

    def create(self, model, name):
        """显式要求 Dawn 使用 Vulkan；CPU 是运行库未支持节点的回退。"""
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.log_severity_level = 3
        options.enable_profiling = True
        options.profile_file_prefix = str(self.profile_dir / f'{len(self.sessions):02d}-{name}')
        if self.device is not None:
            options.add_session_config_entry('ep.webgpuexecutionprovider.dawnBackendType', 'Vulkan')
            options.add_provider_for_devices([self.device], {})
            session = ort.InferenceSession(model, sess_options=options)
            # ORT 在创建插件失败时可能自动重建纯 CPU 会话，必须立即识别这种回退。
            provider_options = session.get_provider_options().get('WebGpuExecutionProvider')
            if provider_options is None or provider_options.get('dawnBackendType') != 'Vulkan':
                raise RuntimeError('WebGPU Vulkan 会话创建失败或被回退为 CPU')
        else:
            session = ort.InferenceSession(model, sess_options=options, providers=['CPUExecutionProvider'])
        self.sessions.append((name, session))
        return session

    def finish(self):
        """profiling 是每次运行的事件数；同一节点多次调用会重复计数。"""
        stages = {}
        for name, session in self.sessions:
            filename = pathlib.Path(session.end_profiling())
            events = json.loads(filename.read_text(encoding='utf-8'))
            stage = name.split('.', 1)[0]
            summary = stages.setdefault(stage, {'providers': collections.Counter(), 'cpu_operators': collections.Counter()})
            for event in events:
                args = event.get('args', {})
                provider = args.get('provider')
                if not provider:
                    continue
                summary['providers'][provider] += 1
                if provider == 'CPUExecutionProvider':
                    summary['cpu_operators'][args.get('op_name', 'unknown')] += 1
        return {stage: {key: dict(value) for key, value in summary.items()} for stage, summary in stages.items()}

    def device_info(self):
        if self.device is None:
            return None
        return {'vendor_id': f'0x{self.device.device.vendor_id:04x}',
                'device_id': f'0x{self.device.device.device_id:04x}', 'backend': 'Vulkan'}
