package com.aasc.asr

import android.Manifest
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.Switch
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext

// 独立 ASR 主界面：模型、文件和识别操作放后台线程，所有视图更新回到主线程。
class MainActivity : AppCompatActivity() {
    private val engine = AsrEngine()
    private val voiceprintEngine = SherpaVoiceprintEngine()
    private val denoiseEngine = SherpaDenoiseEngine()
    private val streamingEngine = StreamingAsrEngine()
    private val audioPlayer = PcmAudioPlayer()
    private lateinit var coordinator: AsrCoordinator
    private lateinit var voiceprintCoordinator: VoiceprintTestCoordinator
    private lateinit var recorder: AudioRecorder
    private lateinit var modelStatus: TextView
    private lateinit var audioStatus: TextView
    private lateinit var audioVolumeChart: VolumeChartView
    private lateinit var resultText: TextView
    private lateinit var recordButton: Button
    private lateinit var recognizeButton: Button
    private lateinit var playAudioButton: Button
    private lateinit var saveAudioButton: Button
    private lateinit var backendButton: Button
    private lateinit var gpuRow: LinearLayout
    private lateinit var gpuModeButton: Button
    private lateinit var gpuSmoothButton: Button
    private lateinit var cpuRow: LinearLayout
    private lateinit var coreModeButton: Button
    private lateinit var coreCountButton: Button
    private lateinit var cpuModeSpinner: Spinner
    private lateinit var audioInputSpinner: Spinner
    private lateinit var refreshAudioInputButton: Button
    private lateinit var audioInputStatus: TextView
    private lateinit var httpStatus: TextView
    private lateinit var httpPortInput: EditText
    private lateinit var httpToggleButton: Button
    private lateinit var asrDenoiseCheck: Switch
    private lateinit var voiceprintStatus: TextView
    private lateinit var voiceprintModelSpinner: Spinner
    private lateinit var voiceprintPrecisionSpinner: Spinner
    private lateinit var voiceprintBackendButton: Button
    private lateinit var speakerName: EditText
    private lateinit var voiceprintDenoiseCheck: Switch
    private lateinit var registerSpeakerButton: Button
    private lateinit var voiceprintSpeakerCountSpinner: Spinner
    private lateinit var testSingleButton: Button
    private lateinit var testMultiButton: Button
    private lateinit var testMultiFastButton: Button
    private lateinit var voiceprintResult: TextView
    private val background: ExecutorService = Executors.newCachedThreadPool()
    private val audioManager: AudioManager by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
    private val mainHandler = Handler(Looper.getMainLooper())
    private var audioInputDevices = listOf(AudioInputDevice.systemDefault())
    private var selectedAudioInputDevice = AudioInputDevice.systemDefault()
    private var refreshingAudioInputs = false
    private var bluetoothPermissionDenied = false
    private var selectedSamples: FloatArray? = null
    @Volatile
    private var selectedBackend = AsrEngine.Backend.GPU_VULKAN
    @Volatile
    private var selectedGpuMode = AsrEngine.GpuMode.AUTO
    @Volatile
    private var selectedGpuLowPriority = false
    @Volatile
    private var selectedCpuMode = CpuMode.AUTO
    @Volatile
    private var selectedCoreMode = CpuCoreMode.BIG
    @Volatile
    private var selectedCoreCount = 4
    @Volatile
    private var asrReloading = false
    private var modelReady = false
    private var httpServer: AsrHttpServer? = null
    @Volatile
    private var tlsContext: SSLContext? = null
    private var voiceprintActionBusy = false
    @Volatile
    private var selectedVoiceprintModel = VoiceprintModel.ERES2NET_BASE
    @Volatile
    private var selectedVoiceprintPrecision = VoiceprintPrecision.FP32
    @Volatile
    private var selectedVoiceprintGpuMode = SherpaVoiceprintEngine.GpuMode.AUTO

    private val requestRecordPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startRecording() else audioStatus.text = "麦克风权限被拒绝"
    }

    private val requestBluetoothConnectPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        bluetoothPermissionDenied = !granted
        refreshAudioInputDevices(requestBluetoothPermission = false)
    }

    private val audioDeviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
            refreshAudioInputsAfterDeviceChange()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
            refreshAudioInputsAfterDeviceChange()
        }
    }

    private val selectAudio = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        audioStatus.text = "正在读取音频…"
        background.execute {
            try {
                val samples = AudioFileDecoder.decode(this, uri)
                runOnUiThread {
                    audioPlayer.stop()
                    playAudioButton.isEnabled = true
                    selectedSamples = samples
                    audioVolumeChart.setVolumePoints(AudioVolumeEnvelope.fromSamples(samples))
                    audioVolumeChart.visibility = if (samples.isEmpty()) View.GONE else View.VISIBLE
                    saveAudioButton.isEnabled = samples.isNotEmpty()
                    audioStatus.text = "已选择音频：${samples.size / AudioRecorder.SAMPLE_RATE} 秒"
                }
            } catch (error: Exception) {
                runOnUiThread { audioStatus.text = "读取音频失败：${error.message ?: "格式不支持"}" }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        bindViews()
        setupCpuMode()
        recorder = AudioRecorder(this, audioManager)
        coordinator = AsrCoordinator(engine, denoiseEngine)
        voiceprintCoordinator = VoiceprintTestCoordinator(engine, voiceprintEngine, denoiseEngine)
        setupAudioInput()
        setupVoiceprintModel()
        refreshVoiceprintStatus()
        loadModel()
    }

    private fun bindViews() {
        modelStatus = findViewById(R.id.modelStatus)
        audioStatus = findViewById(R.id.audioStatus)
        audioVolumeChart = findViewById(R.id.audioVolumeChart)
        resultText = findViewById(R.id.resultText)
        recordButton = findViewById(R.id.recordButton)
        recognizeButton = findViewById(R.id.recognizeButton)
        playAudioButton = findViewById(R.id.playAudioButton)
        saveAudioButton = findViewById(R.id.saveAudioButton)
        backendButton = findViewById(R.id.backendButton)
        gpuRow = findViewById(R.id.gpuRow)
        gpuModeButton = findViewById(R.id.gpuModeButton)
        gpuSmoothButton = findViewById(R.id.gpuSmoothButton)
        cpuRow = findViewById(R.id.cpuRow)
        coreModeButton = findViewById(R.id.coreModeButton)
        coreCountButton = findViewById(R.id.coreCountButton)
        cpuModeSpinner = findViewById(R.id.cpuModeSpinner)
        audioInputSpinner = findViewById(R.id.audioInputSpinner)
        refreshAudioInputButton = findViewById(R.id.refreshAudioInputButton)
        audioInputStatus = findViewById(R.id.audioInputStatus)
        httpStatus = findViewById(R.id.httpStatus)
        httpPortInput = findViewById(R.id.httpPortInput)
        httpToggleButton = findViewById(R.id.httpToggleButton)
        asrDenoiseCheck = findViewById(R.id.asrDenoise)
        voiceprintStatus = findViewById(R.id.voiceprintStatus)
        voiceprintModelSpinner = findViewById(R.id.voiceprintModelSpinner)
        voiceprintPrecisionSpinner = findViewById(R.id.voiceprintPrecisionSpinner)
        voiceprintBackendButton = findViewById(R.id.voiceprintBackendButton)
        speakerName = findViewById(R.id.speakerName)
        voiceprintDenoiseCheck = findViewById(R.id.voiceprintDenoise)
        registerSpeakerButton = findViewById(R.id.registerSpeaker)
        voiceprintSpeakerCountSpinner = findViewById(R.id.speakerCount)
        testSingleButton = findViewById(R.id.testSingle)
        testMultiButton = findViewById(R.id.testMulti)
        testMultiFastButton = findViewById(R.id.testMultiFast)
        voiceprintResult = findViewById(R.id.voiceprintResult)
        recordButton.setOnClickListener { toggleRecording() }
        findViewById<Button>(R.id.selectAudioButton).setOnClickListener { selectAudio.launch(arrayOf("audio/*")) }
        playAudioButton.setOnClickListener { toggleAudioPlayback() }
        saveAudioButton.setOnClickListener { saveCurrentWav() }
        recognizeButton.setOnClickListener { recognizeSelectedAudio() }
        registerSpeakerButton.setOnClickListener { registerSelectedVoiceprint() }
        testSingleButton.setOnClickListener { testVoiceprint(VoiceprintMode.SHERPA_SINGLE) }
        testMultiButton.setOnClickListener { testVoiceprint(VoiceprintMode.SHERPA_MULTI) }
        testMultiFastButton.setOnClickListener { testVoiceprint(VoiceprintMode.SHERPA_MULTI_FAST) }
        httpToggleButton.setOnClickListener { toggleHttpServer() }
        httpToggleButton.isEnabled = false
        refreshAudioInputButton.setOnClickListener { refreshAudioInputDevices(requestBluetoothPermission = true) }
        setupVoiceprintSpeakerCount()
    }

    private fun setupCpuMode() {
        val preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE)
        selectedCpuMode = CpuMode.fromPersistedValue(preferences.getInt(CPU_MODE_KEY, 0))
        selectedBackend = AsrEngine.Backend.fromPersistedValue(preferences.getInt(BACKEND_KEY, AsrEngine.Backend.GPU_VULKAN.persistedValue))
        selectedGpuMode = AsrEngine.GpuMode.fromNativeCode(preferences.getInt(GPU_MODE_KEY, AsrEngine.GpuMode.AUTO.nativeCode))
        selectedGpuLowPriority = preferences.getBoolean(GPU_LOW_PRIO_KEY, false)
        selectedCoreMode = when (selectedCpuMode) {
            CpuMode.BIG -> CpuCoreMode.BIG
            CpuMode.LITTLE -> CpuCoreMode.LITTLE
            CpuMode.AUTO -> CpuCoreMode.AUTO
        }
        val maxC = engine.cpuTopology.maxCountFor(selectedCoreMode)
        selectedCoreCount = preferences.getInt(CPU_THREADS_KEY, maxC.coerceAtMost(4)).coerceIn(1, maxC)

        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, CpuMode.values().map { it.displayName })
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        cpuModeSpinner.adapter = adapter
        cpuModeSpinner.setSelection(selectedCpuMode.ordinal)

        backendButton.setOnClickListener {
            if (asrReloading || coordinator.isBusy()) return@setOnClickListener
            selectedBackend = if (selectedBackend == AsrEngine.Backend.GPU_VULKAN) {
                AsrEngine.Backend.CPU_SHERPA
            } else {
                AsrEngine.Backend.GPU_VULKAN
            }
            preferences.edit().putInt(BACKEND_KEY, selectedBackend.persistedValue).apply()
            reloadAsrEngine()
        }
        gpuModeButton.setOnClickListener {
            if (asrReloading || coordinator.isBusy()) return@setOnClickListener
            val modes = AsrEngine.GpuMode.values()
            val labels = modes.map { it.label }.toTypedArray()
            AlertDialog.Builder(this)
                .setTitle("选择 GPU 推理方式")
                .setSingleChoiceItems(labels, selectedGpuMode.ordinal) { dialog, which ->
                    dialog.dismiss()
                    val chosen = modes[which]
                    if (chosen == selectedGpuMode && modelReady) return@setSingleChoiceItems
                    selectedGpuMode = chosen
                    preferences.edit().putInt(GPU_MODE_KEY, chosen.nativeCode).apply()
                    reloadAsrEngine()
                }
                .setNegativeButton("取消", null)
                .show()
        }
        gpuSmoothButton.setOnClickListener {
            if (asrReloading || coordinator.isBusy()) return@setOnClickListener
            selectedGpuLowPriority = !selectedGpuLowPriority
            preferences.edit().putBoolean(GPU_LOW_PRIO_KEY, selectedGpuLowPriority).apply()
            reloadAsrEngine()
        }
        coreModeButton.setOnClickListener {
            if (asrReloading || coordinator.isBusy()) return@setOnClickListener
            val modes = CpuCoreMode.values()
            selectedCoreMode = modes[(selectedCoreMode.ordinal + 1) % modes.size]
            selectedCpuMode = when (selectedCoreMode) {
                CpuCoreMode.BIG -> CpuMode.BIG
                CpuCoreMode.LITTLE -> CpuMode.LITTLE
                CpuCoreMode.AUTO -> CpuMode.AUTO
            }
            val limit = engine.cpuTopology.maxCountFor(selectedCoreMode)
            if (selectedCoreCount > limit) selectedCoreCount = limit
            cpuModeSpinner.setSelection(selectedCpuMode.ordinal)
            preferences.edit()
                .putInt(CPU_MODE_KEY, selectedCpuMode.persistedValue)
                .putInt(CPU_THREADS_KEY, selectedCoreCount)
                .apply()
            reloadAsrEngine()
        }
        coreCountButton.setOnClickListener {
            if (asrReloading || coordinator.isBusy()) return@setOnClickListener
            val limit = engine.cpuTopology.maxCountFor(selectedCoreMode)
            selectedCoreCount = if (selectedCoreCount >= limit) 1 else selectedCoreCount + 1
            preferences.edit().putInt(CPU_THREADS_KEY, selectedCoreCount).apply()
            reloadAsrEngine()
        }
        updateBackendOptionButtons()
    }

    private fun updateBackendOptionButtons() {
        val maxC = engine.cpuTopology.maxCountFor(selectedCoreMode)
        if (selectedCoreCount > maxC) selectedCoreCount = maxC
        val isGpu = selectedBackend == AsrEngine.Backend.GPU_VULKAN
        backendButton.text = if (isGpu) "后端：GPU" else "后端：CPU (sherpa-onnx)"
        gpuModeButton.text = "GPU：${selectedGpuMode.label}"
        gpuSmoothButton.text = if (selectedGpuLowPriority) "防卡顿：开" else "防卡顿：关"
        coreModeButton.text = "核心：${selectedCoreMode.label} (${maxC}核)"
        coreCountButton.text = "核心数：$selectedCoreCount / $maxC"
        gpuRow.visibility = if (isGpu) View.VISIBLE else View.GONE
        cpuRow.visibility = if (isGpu) View.GONE else View.VISIBLE
    }

    private fun setBackendButtonsEnabled(enabled: Boolean) {
        backendButton.isEnabled = enabled
        gpuModeButton.isEnabled = enabled
        gpuSmoothButton.isEnabled = enabled
        coreModeButton.isEnabled = enabled
        coreCountButton.isEnabled = enabled
    }

    private fun reloadAsrEngine() {
        if (asrReloading) return
        val targetBackend = selectedBackend
        val targetGpuMode = selectedGpuMode
        val targetLowPrio = selectedGpuLowPriority
        val targetCoreMode = selectedCoreMode
        val targetCoreCount = selectedCoreCount
        asrReloading = true
        modelReady = false
        setBackendButtonsEnabled(false)
        recognizeButton.isEnabled = false
        updateBackendOptionButtons()
        val label = if (targetBackend == AsrEngine.Backend.GPU_VULKAN) {
            if (targetLowPrio) "GPU · ${targetGpuMode.label} · 防卡顿" else "GPU · ${targetGpuMode.label}"
        } else {
            "CPU ${targetCoreMode.label}×$targetCoreCount"
        }
        modelStatus.text = "正在切换 ASR 后端 ($label)…"
        background.execute {
            try {
                val t0 = SystemClock.elapsedRealtime()
                val modelDir = File(filesDir, "models/sensevoice")
                AsrModelFiles.ensureCopied(assets, modelDir)
                val loaded = engine.load(
                    File(modelDir, "model.int8.onnx"),
                    File(modelDir, "tokens.txt"),
                    "auto",
                    targetBackend,
                    targetCoreMode,
                    targetCoreCount,
                    targetGpuMode,
                    targetLowPrio
                )
                val loadMs = SystemClock.elapsedRealtime() - t0
                modelReady = loaded
                if (loaded) {
                    selectedBackend = engine.activeBackend
                    if (engine.activeBackend == AsrEngine.Backend.GPU_VULKAN) {
                        selectedGpuMode = engine.activeGpuMode
                        selectedGpuLowPriority = engine.activeGpuLowPriority
                    } else {
                        selectedCoreMode = engine.activeCpuCoreMode
                        selectedCoreCount = engine.activeCpuThreads
                    }
                }
                val desc = engine.backendDescription
                runOnUiThread {
                    asrReloading = false
                    updateBackendOptionButtons()
                    setBackendButtonsEnabled(true)
                    recognizeButton.isEnabled = true
                    updateVoiceprintActionState()
                    modelStatus.text = if (loaded) {
                        "就绪 · $desc (加载 ${loadMs}ms)"
                    } else {
                        getString(R.string.model_load_failed, "切换后端失败")
                    }
                }
            } catch (error: Exception) {
                modelReady = false
                runOnUiThread {
                    asrReloading = false
                    setBackendButtonsEnabled(true)
                    recognizeButton.isEnabled = true
                    updateVoiceprintActionState()
                    modelStatus.text = getString(R.string.model_load_failed, error.message ?: "未知错误")
                }
            }
        }
    }

    /** 配置原生 ASR 的输入设备选择，并恢复上次可用的设备。 */
    private fun setupAudioInput() {
        val preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE)
        audioInputSpinner.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: android.view.View?, position: Int, id: Long) {
                if (refreshingAudioInputs) return
                val device = audioInputDevices.getOrNull(position) ?: return
                selectedAudioInputDevice = device
                preferences.edit().putString(AUDIO_INPUT_DEVICE_KEY, device.persistenceKey).apply()
                audioInputStatus.text = getString(R.string.audio_input_selected, device.displayName)
            }

            override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
        }
        refreshAudioInputDevices(requestBluetoothPermission = false)
    }

    /**
     * 读取当前输入设备。只有用户主动刷新时才触发蓝牙权限申请，避免 APK 首次启动就弹权限框。
     */
    private fun refreshAudioInputDevices(requestBluetoothPermission: Boolean) {
        if (requestBluetoothPermission && needsBluetoothConnectPermission()) {
            audioInputStatus.setText(R.string.audio_input_permission_required)
            requestBluetoothConnectPermission.launch(Manifest.permission.BLUETOOTH_CONNECT)
            return
        }
        val preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE)
        val persistedKey = preferences.getString(AUDIO_INPUT_DEVICE_KEY, null)
        val devices = try {
            AudioInputDevice.enumerate(audioManager)
        } catch (_: SecurityException) {
            bluetoothPermissionDenied = true
            listOf(AudioInputDevice.systemDefault())
        } catch (_: Exception) {
            listOf(AudioInputDevice.systemDefault())
        }
        audioInputDevices = devices
        val restored = persistedKey?.let { key -> devices.firstOrNull { it.persistenceKey == key } }
        val selected = restored ?: if (persistedKey == null) {
            AudioInputDevice.preferredDefault(devices)
        } else {
            devices.first()
        }
        val fellBack = restored == null && persistedKey != null && persistedKey != AudioInputDevice.SYSTEM_DEFAULT_KEY
        selectedAudioInputDevice = selected
        if (fellBack || persistedKey == null) {
            preferences.edit().putString(AUDIO_INPUT_DEVICE_KEY, selected.persistenceKey).apply()
        }

        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, devices.map { it.displayName })
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        refreshingAudioInputs = true
        audioInputSpinner.adapter = adapter
        audioInputSpinner.setSelection(devices.indexOf(selected).coerceAtLeast(0), false)
        refreshingAudioInputs = false
        audioInputStatus.text = when {
            fellBack -> getString(R.string.audio_input_fallback)
            bluetoothPermissionDenied -> getString(R.string.audio_input_permission_denied)
            else -> getString(R.string.audio_input_selected, selected.displayName)
        }
        updateAudioInputControls()
    }

    private fun refreshAudioInputsAfterDeviceChange() {
        if (!::recorder.isInitialized || recorder.isRecording()) return
        mainHandler.post { refreshAudioInputDevices(requestBluetoothPermission = false) }
    }

    private fun needsBluetoothConnectPermission(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED

    private fun updateAudioInputControls() {
        val enabled = !recorder.isRecording()
        audioInputSpinner.isEnabled = enabled
        refreshAudioInputButton.isEnabled = enabled
    }

    private fun setupVoiceprintSpeakerCount() {
        val labels = buildList {
            add(getString(R.string.voiceprint_count_auto))
            (VoiceprintSpeakerCount.MIN..VoiceprintSpeakerCount.MAX).forEach { count ->
                add(getString(R.string.voiceprint_count_format, count))
            }
        }
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels)
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        voiceprintSpeakerCountSpinner.adapter = adapter
        voiceprintSpeakerCountSpinner.setSelection(0)
    }

    private fun setupVoiceprintModel() {
        val models = VoiceprintModel.values()
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, models.map { it.displayName })
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        voiceprintModelSpinner.adapter = adapter
        voiceprintModelSpinner.setSelection(selectedVoiceprintModel.ordinal)
        voiceprintModelSpinner.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: android.view.View?, position: Int, id: Long) {
                val model = models.getOrNull(position) ?: return
                if (model == selectedVoiceprintModel || !voiceprintCoordinator.isReady()) return
                reloadVoiceprintVariant(model.variant(selectedVoiceprintPrecision))
            }

            override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
        }

        val precisions = VoiceprintPrecision.values()
        val precisionAdapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, precisions.map { it.displayName })
        precisionAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        voiceprintPrecisionSpinner.adapter = precisionAdapter
        voiceprintPrecisionSpinner.setSelection(selectedVoiceprintPrecision.ordinal)
        voiceprintPrecisionSpinner.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: android.view.View?, position: Int, id: Long) {
                val precision = precisions.getOrNull(position) ?: return
                if (precision == selectedVoiceprintPrecision || !voiceprintCoordinator.isReady()) return
                reloadVoiceprintVariant(selectedVoiceprintModel.variant(precision))
            }

            override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
        }

        val preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE)
        selectedVoiceprintGpuMode = SherpaVoiceprintEngine.GpuMode.fromNativeCode(
            preferences.getInt(VP_GPU_MODE_KEY, SherpaVoiceprintEngine.GpuMode.AUTO.nativeCode)
        )
        voiceprintBackendButton.text = "声纹后端：${selectedVoiceprintGpuMode.label}"
        voiceprintBackendButton.setOnClickListener {
            if (voiceprintActionBusy || !voiceprintCoordinator.isReady()) return@setOnClickListener
            val modes = SherpaVoiceprintEngine.GpuMode.values()
            val labels = modes.map { it.label }.toTypedArray()
            AlertDialog.Builder(this)
                .setTitle("选择声纹推理后端")
                .setSingleChoiceItems(labels, selectedVoiceprintGpuMode.ordinal) { dialog, which ->
                    dialog.dismiss()
                    val picked = modes.getOrNull(which) ?: return@setSingleChoiceItems
                    if (picked != selectedVoiceprintGpuMode) {
                        selectedVoiceprintGpuMode = picked
                        preferences.edit().putInt(VP_GPU_MODE_KEY, picked.nativeCode).apply()
                        voiceprintBackendButton.text = "声纹后端：${picked.label}"
                        reloadVoiceprintBackend(picked)
                    }
                }
                .setNegativeButton("取消", null)
                .show()
        }
    }

    private fun loadModel() {
        background.execute {
            try {
                val modelDir = File(filesDir, "models/sensevoice")
                AsrModelFiles.ensureCopied(assets, modelDir)
                val t0 = SystemClock.elapsedRealtime()
                val loaded = engine.load(
                    File(modelDir, "model.int8.onnx"),
                    File(modelDir, "tokens.txt"),
                    "auto",
                    selectedBackend,
                    selectedCoreMode,
                    selectedCoreCount,
                    selectedGpuMode,
                    selectedGpuLowPriority
                )
                val asrLoadMs = SystemClock.elapsedRealtime() - t0
                if (loaded) {
                    selectedBackend = engine.activeBackend
                    if (engine.activeBackend == AsrEngine.Backend.GPU_VULKAN) {
                        selectedGpuMode = engine.activeGpuMode
                        selectedGpuLowPriority = engine.activeGpuLowPriority
                    } else {
                        selectedCoreMode = engine.activeCpuCoreMode
                        selectedCoreCount = engine.activeCpuThreads
                    }
                }
                val backendDesc = engine.backendDescription.ifEmpty { "CPU" }
                val voiceprintDir = File(filesDir, "models/voiceprint")
                VoiceprintModelFiles.ensureCopied(assets, voiceprintDir)
                val voiceprintLoaded = loadVoiceprintModel(selectedVoiceprintModel.variant(selectedVoiceprintPrecision), voiceprintDir)
                val denoiseLoaded = try {
                    val denoiseDir = File(filesDir, "models/speech-enhancement")
                    DenoiseModelFiles.ensureCopied(assets, denoiseDir)
                    denoiseEngine.load(File(denoiseDir, DenoiseModelFiles.FILE_NAMES[0]))
                } catch (_: Exception) {
                    false
                }
                val streamingDir = File(filesDir, "models/streaming")
                StreamingAsrModelFiles.ensureCopied(assets, streamingDir)
                val streamingLoaded = streamingEngine.load(
                    File(streamingDir, StreamingAsrModelFiles.FILE_NAMES[0]),
                    File(streamingDir, StreamingAsrModelFiles.FILE_NAMES[1]),
                    File(streamingDir, StreamingAsrModelFiles.FILE_NAMES[2]),
                    File(streamingDir, StreamingAsrModelFiles.FILE_NAMES[3])
                )
                tlsContext = TlsMaterial.load(assets)
                modelReady = loaded
                runOnUiThread {
                    updateHttpServiceButton()
                    updateBackendOptionButtons()
                    setBackendButtonsEnabled(true)
                    if (httpServer == null) httpStatus.setText(R.string.http_ready)
                    modelStatus.text = when {
                        loaded && voiceprintLoaded && streamingLoaded && denoiseLoaded ->
                            "就绪 · $backendDesc (加载 ${asrLoadMs}ms)\n声纹 / 降噪 / 流式 ASR / HTTPS 均已就绪"
                        loaded && voiceprintLoaded && streamingLoaded ->
                            "就绪 · $backendDesc (加载 ${asrLoadMs}ms)\n声纹 / 流式 ASR / HTTPS 已就绪（降噪未加载）"
                        loaded && voiceprintLoaded ->
                            "就绪 · $backendDesc (加载 ${asrLoadMs}ms)\n声纹已就绪（流式 ASR 未加载）"
                        loaded ->
                            "就绪 · $backendDesc (加载 ${asrLoadMs}ms)\n声纹模型加载失败"
                        else -> getString(R.string.model_load_failed, "请检查内置模型")
                    }
                    refreshVoiceprintStatus()
                }
            } catch (error: Exception) {
                modelReady = false
                voiceprintEngine.release()
                denoiseEngine.release()
                streamingEngine.release()
                tlsContext = null
                runOnUiThread {
                    updateHttpServiceButton()
                    httpStatus.text = "HTTPS 服务不可用：${error.message ?: "模型或证书加载失败"}"
                    modelStatus.text = getString(R.string.model_load_failed, error.message ?: "未知错误")
                    refreshVoiceprintStatus()
                }
            }
        }
    }

    private fun loadVoiceprintModel(
        variant: VoiceprintModelVariant,
        modelDir: File = File(filesDir, "models/voiceprint"),
        gpuMode: SherpaVoiceprintEngine.GpuMode = selectedVoiceprintGpuMode,
        preserveDatabase: Boolean = false
    ): Boolean {
        VoiceprintModelFiles.ensureCopied(assets, modelDir)
        val paths = VoiceprintModelFiles.paths(modelDir, variant)
        return voiceprintCoordinator.loadVariant(variant, paths.embedding, paths.segmentation, gpuMode, preserveDatabase)
            .get(60, TimeUnit.SECONDS)
    }

    private fun reloadVoiceprintBackend(gpuMode: SherpaVoiceprintEngine.GpuMode) {
        if (voiceprintActionBusy) return
        val variant = selectedVoiceprintModel.variant(selectedVoiceprintPrecision)
        voiceprintActionBusy = true
        updateVoiceprintActionState()
        voiceprintStatus.text = "正在切换声纹后端：${gpuMode.label}…"
        background.execute {
            try {
                val t0 = SystemClock.elapsedRealtime()
                val loaded = loadVoiceprintModel(variant, gpuMode = gpuMode, preserveDatabase = true)
                val costMs = SystemClock.elapsedRealtime() - t0
                runOnUiThread {
                    if (loaded) {
                        voiceprintResult.text = "声纹后端已切换：${voiceprintCoordinator.backendDescription()} (加载 ${costMs}ms)"
                    } else {
                        voiceprintResult.text = "声纹后端切换失败：${gpuMode.label}"
                    }
                    refreshVoiceprintStatus()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    voiceprintResult.text = "声纹后端切换失败：${error.cause?.message ?: error.message ?: "未知错误"}"
                    refreshVoiceprintStatus()
                }
            } finally {
                runOnUiThread {
                    voiceprintActionBusy = false
                    updateVoiceprintActionState()
                }
            }
        }
    }

    private fun reloadVoiceprintVariant(variant: VoiceprintModelVariant) {
        if (voiceprintActionBusy) return
        voiceprintActionBusy = true
        updateVoiceprintActionState()
        voiceprintStatus.text = "正在加载 ${variant.displayName}…"
        background.execute {
            try {
                val loaded = loadVoiceprintModel(variant)
                if (loaded) {
                    selectedVoiceprintModel = variant.model
                    selectedVoiceprintPrecision = variant.precision
                }
                runOnUiThread {
                    if (loaded) {
                        voiceprintStatus.text = "${variant.displayName} 已加载，注册库已清空，请重新注册"
                        voiceprintResult.text = "已切换声纹模型：${variant.displayName}"
                    } else {
                        voiceprintStatus.text = "${variant.displayName} 加载失败"
                    }
                    syncVoiceprintSelection()
                    refreshVoiceprintStatus()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    voiceprintStatus.text = "${variant.displayName} 加载失败：${error.cause?.message ?: error.message ?: "未知错误"}"
                    syncVoiceprintSelection()
                    refreshVoiceprintStatus()
                }
            } finally {
                runOnUiThread {
                    voiceprintActionBusy = false
                    updateVoiceprintActionState()
                }
            }
        }
    }

    private fun toggleRecording() {
        if (recorder.isRecording()) {
            recordButton.isEnabled = false
            background.execute {
                val samples = recorder.stop()
                val recordingError = recorder.errorMessage()
                val captureStats = recorder.captureStats()
                runOnUiThread {
                    audioPlayer.stop()
                    playAudioButton.isEnabled = true
                    saveAudioButton.isEnabled = samples.isNotEmpty()
                    recordButton.isEnabled = true
                    recordButton.setText(R.string.record_start)
                    updateAudioInputControls()
                    refreshAudioInputDevices(requestBluetoothPermission = false)
                    selectedSamples = samples
                    audioVolumeChart.setVolumePoints(captureStats.volumeEnvelope)
                    audioVolumeChart.visibility = if (captureStats.volumeEnvelope.isEmpty()) View.GONE else View.VISIBLE
                    audioStatus.text = when {
                        samples.isNotEmpty() && captureStats.hasSignal ->
                            "录音完成：${samples.size / AudioRecorder.SAMPLE_RATE} 秒；${captureStats.summary()}"
                        samples.isNotEmpty() ->
                            "录音完成但没有有效声音；${captureStats.summary()}"
                        recordingError != null -> "录音失败：$recordingError"
                        else -> "录音完成：0 秒；${captureStats.summary()}"
                    }
                }
            }
        } else if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startRecording()
        } else requestRecordPermission.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun startRecording() {
        // 开始前重新读取设备，处理用户在页面停留期间拔出或断开蓝牙麦克风的情况。
        refreshAudioInputDevices(requestBluetoothPermission = false)
        audioVolumeChart.clear()
        audioVolumeChart.visibility = View.GONE
        val selectedDevice = selectedAudioInputDevice
        recordButton.isEnabled = false
        audioStatus.text = if (selectedDevice.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
            getString(R.string.audio_input_connecting)
        } else {
            "正在启动录音…"
        }
        background.execute {
            var started = recorder.start(selectedDevice.platformDevice)
            var actualDevice = selectedDevice
            var fellBackToDefault = false
            if (!started && !selectedDevice.isSystemDefault) {
                // 设备可能在刷新和创建 AudioRecord 之间断开，失败时立即回退系统默认，避免整次录音不可用。
                actualDevice = audioInputDevices.firstOrNull { it.isSystemDefault } ?: AudioInputDevice.systemDefault()
                started = recorder.start(preferredDevice = null)
                fellBackToDefault = started
            }
            runOnUiThread {
                recordButton.isEnabled = true
                if (fellBackToDefault) {
                    selectedAudioInputDevice = actualDevice
                    getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                        .putString(AUDIO_INPUT_DEVICE_KEY, actualDevice.persistenceKey)
                        .apply()
                    audioInputSpinner.setSelection(0, false)
                    audioInputStatus.setText(R.string.audio_input_fallback)
                }
                if (started) {
                    saveAudioButton.isEnabled = false
                    recordButton.setText(R.string.record_stop)
                    updateAudioInputControls()
                    audioStatus.text = getString(R.string.audio_input_recording, actualDevice.displayName)
                } else {
                    updateAudioInputControls()
                    audioStatus.text = "录音启动失败：${recorder.errorMessage() ?: "请检查麦克风和蓝牙连接"}"
                }
            }
        }
    }

    private fun saveCurrentWav() {
        val samples = selectedSamples
        if (samples == null || samples.isEmpty()) {
            audioStatus.text = "请先录音或选择音频"
            return
        }
        saveAudioButton.isEnabled = false
        audioStatus.text = "保存 WAV 中…"
        background.execute {
            try {
                val location = WavFileSaver.save(this, samples)
                runOnUiThread {
                    audioStatus.text = "WAV 已保存：$location"
                    saveAudioButton.isEnabled = true
                }
            } catch (error: Exception) {
                runOnUiThread {
                    audioStatus.text = "保存 WAV 失败：${error.message ?: "存储不可用"}"
                    saveAudioButton.isEnabled = true
                }
            }
        }
    }

    private fun recognizeSelectedAudio() {
        if (!modelReady) { resultText.text = "模型尚未就绪"; return }
        val samples = selectedSamples?.copyOf()
        if (samples == null) { resultText.text = "请先录音或选择音频"; return }
        val validation = UiStatus.validate(samples)
        if (validation.isNotEmpty()) { resultText.text = validation; return }
        val denoise = asrDenoiseCheck.isChecked
        recognizeButton.isEnabled = false
        setBackendButtonsEnabled(false)
        resultText.text = getString(R.string.recognizing)
        background.execute {
            try {
                val result = coordinator.submit(samples, selectedCpuMode, AsrLanguageMode.ZH, denoise).get()
                val tag = if (engine.activeBackend == AsrEngine.Backend.GPU_VULKAN) {
                    engine.backendDescription.substringBefore(" · ").ifEmpty { "GPU" }
                } else {
                    "CPU ${engine.activeCpuCoreMode.label}×${engine.activeCpuThreads}"
                }
                runOnUiThread { resultText.text = "${UiStatus.result(result.text, result.elapsedMs)} ($tag)" }
            } catch (error: Exception) {
                runOnUiThread { resultText.text = "识别失败：${error.cause?.message ?: error.message ?: "未知错误"}" }
            } finally {
                runOnUiThread {
                    recognizeButton.isEnabled = true
                    setBackendButtonsEnabled(!asrReloading)
                }
            }
        }
    }

    private fun refreshVoiceprintStatus() {
        if (!voiceprintCoordinator.isReady()) {
            voiceprintStatus.setText(R.string.voiceprint_not_ready)
            updateVoiceprintActionState()
            return
        }
        val speakers = voiceprintCoordinator.registeredSpeakers()
        val speakerText = if (speakers.isEmpty()) "无" else speakers.joinToString("、")
        voiceprintStatus.text = buildString {
            appendLine("声纹模型已就绪：${voiceprintCoordinator.variant().displayName}")
            appendLine("声纹加速后端：${voiceprintCoordinator.backendDescription()}")
            appendLine("embedding 维度：${voiceprintCoordinator.embeddingDim()}")
            appendLine("匹配阈值：${voiceprintCoordinator.matchThreshold()}")
            appendLine("已注册声纹：$speakerText")
        }
        voiceprintBackendButton.text = "声纹后端：${selectedVoiceprintGpuMode.label}"
        updateVoiceprintActionState()
    }

    private fun updateVoiceprintActionState() {
        val voiceprintReady = voiceprintCoordinator.isReady()
        val canRegister = voiceprintReady && !voiceprintActionBusy
        val canTest = modelReady && voiceprintReady && !voiceprintActionBusy
        registerSpeakerButton.isEnabled = canRegister
        testSingleButton.isEnabled = canTest
        testMultiButton.isEnabled = canTest
        testMultiFastButton.isEnabled = canTest
        voiceprintSpeakerCountSpinner.isEnabled = canTest
        voiceprintModelSpinner.isEnabled = voiceprintReady && !voiceprintActionBusy
        voiceprintPrecisionSpinner.isEnabled = voiceprintReady && !voiceprintActionBusy
        voiceprintBackendButton.isEnabled = voiceprintReady && !voiceprintActionBusy
    }

    private fun syncVoiceprintSelection() {
        val variant = voiceprintCoordinator.variant()
        selectedVoiceprintModel = variant.model
        selectedVoiceprintPrecision = variant.precision
        voiceprintModelSpinner.setSelection(variant.model.ordinal, false)
        voiceprintPrecisionSpinner.setSelection(variant.precision.ordinal, false)
    }

    private fun selectedVoiceprintSpeakerCount(): Int {
        val position = voiceprintSpeakerCountSpinner.selectedItemPosition
        val rawValue = if (position == 0) "AUTO" else position.toString()
        return VoiceprintSpeakerCount.parse(rawValue) ?: VoiceprintSpeakerCount.AUTO
    }

    private fun registerSelectedVoiceprint() {
        if (voiceprintActionBusy) return
        if (!voiceprintCoordinator.isReady()) {
            voiceprintResult.text = getString(R.string.voiceprint_not_ready)
            return
        }
        val name = speakerName.text.toString().trim()
        if (name.isEmpty()) {
            voiceprintResult.text = "请输入注册名称"
            return
        }
        val samples = selectedSamples?.copyOf()
        if (samples == null) {
            voiceprintResult.text = "请先录音或选择音频"
            return
        }
        val validation = UiStatus.validate(samples)
        if (validation.isNotEmpty()) {
            voiceprintResult.text = validation
            return
        }
        val voiceprintDenoise = voiceprintDenoiseCheck.isChecked
        voiceprintActionBusy = true
        updateVoiceprintActionState()
        voiceprintResult.text = "正在注册声纹…"
        background.execute {
            try {
                val result = voiceprintCoordinator.register(
                    name,
                    samples,
                    selectedCpuMode,
                    voiceprintDenoise
                ).get()
                runOnUiThread {
                    voiceprintResult.text = UiStatus.voiceprintRegistration(result)
                    refreshVoiceprintStatus()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    voiceprintResult.text = "声纹注册失败：${error.cause?.message ?: error.message ?: "未知错误"}"
                }
            } finally {
                runOnUiThread {
                    voiceprintActionBusy = false
                    updateVoiceprintActionState()
                }
            }
        }
    }

    private fun testVoiceprint(mode: VoiceprintMode) {
        if (voiceprintActionBusy) return
        if (!modelReady || !voiceprintCoordinator.isReady()) {
            voiceprintResult.text = "ASR 或声纹模型尚未就绪"
            return
        }
        val samples = selectedSamples?.copyOf()
        if (samples == null) {
            voiceprintResult.text = "请先录音或选择音频"
            return
        }
        val validation = UiStatus.validate(samples)
        if (validation.isNotEmpty()) {
            voiceprintResult.text = validation
            return
        }
        val request = VoiceprintUiRequest.create(
            mode,
            selectedVoiceprintSpeakerCount(),
            asrDenoiseCheck.isChecked,
            voiceprintDenoiseCheck.isChecked
        )
        voiceprintActionBusy = true
        updateVoiceprintActionState()
        voiceprintResult.text = "正在执行 ${mode.name}…"
        background.execute {
            try {
                val result = voiceprintCoordinator.test(
                    request.mode,
                    samples,
                    selectedCpuMode,
                    request.speakerCount,
                    request.asrDenoise,
                    request.voiceprintDenoise,
                    AsrLanguageMode.ZH
                ).get()
                runOnUiThread { voiceprintResult.text = UiStatus.voiceprintResult(result) }
            } catch (error: Exception) {
                runOnUiThread {
                    voiceprintResult.text = "声纹测试失败：${error.cause?.message ?: error.message ?: "未知错误"}"
                }
            } finally {
                runOnUiThread {
                    voiceprintActionBusy = false
                    updateVoiceprintActionState()
                }
            }
        }
    }

    private fun toggleAudioPlayback() {
        val samples = selectedSamples
        if (samples == null) {
            audioStatus.text = "请先录音或选择音频"
            return
        }
        if (audioPlayer.isPlaying()) {
            audioPlayer.stop()
            playAudioButton.setText(R.string.play_audio)
            audioStatus.text = "已停止播放"
            return
        }
        playAudioButton.isEnabled = false
        audioStatus.text = "准备播放音频…"
        background.execute {
            try {
                audioPlayer.play(samples)
                runOnUiThread {
                    playAudioButton.isEnabled = true
                    playAudioButton.setText(R.string.stop_audio)
                    audioStatus.text = "正在播放音频"
                }
            } catch (error: Exception) {
                runOnUiThread {
                    playAudioButton.isEnabled = true
                    playAudioButton.setText(R.string.play_audio)
                    audioStatus.text = "播放失败：${error.message ?: "设备不支持"}"
                }
            }
        }
    }

    private fun updateHttpServiceButton() {
        httpToggleButton.isEnabled = httpServer != null || tlsContext != null
    }

    private fun toggleHttpServer() {
        val running = httpServer
        if (running != null) {
            running.stop()
            httpServer = null
            httpStatus.setText(R.string.http_stopped)
            httpToggleButton.setText(R.string.http_start)
            updateHttpServiceButton()
            return
        }
        val port = httpPortInput.text.toString().toIntOrNull()
        if (port == null || port !in 1024..65535) { httpStatus.text = "HTTPS 端口必须是 1024-65535"; return }
        val readyTlsContext = tlsContext
        if (readyTlsContext == null) {
            httpStatus.setText(R.string.http_not_ready)
            updateHttpServiceButton()
            return
        }
        background.execute {
            val server = AsrHttpServer(
                engine,
                coordinator,
                voiceprintCoordinator,
                streamingEngine,
                readyTlsContext,
                voiceprintModelLoader = ::switchVoiceprintVariantFromHttp,
                cpuModeProvider = { selectedCpuMode }
            )
            val started = server.start(port)
            runOnUiThread {
                if (started.isSuccess) {
                    httpServer = server
                    httpStatus.text = "HTTPS 服务：${server.addressText()}"
                    httpToggleButton.setText(R.string.http_stop)
                } else {
                    httpStatus.text = "HTTPS 启动失败：${started.exceptionOrNull()?.message ?: "端口不可用"}"
                    updateHttpServiceButton()
                }
            }
        }
    }

    private fun switchVoiceprintVariantFromHttp(variant: VoiceprintModelVariant): Boolean {
        if (voiceprintCoordinator.isBusy()) throw AsrBusyException()
        val loaded = loadVoiceprintModel(variant)
        if (loaded) {
            selectedVoiceprintModel = variant.model
            selectedVoiceprintPrecision = variant.precision
            runOnUiThread {
                syncVoiceprintSelection()
                refreshVoiceprintStatus()
            }
        }
        return loaded
    }

    override fun onDestroy() {
        httpServer?.stop()
        audioPlayer.stop()
        coordinator.shutdown()
        voiceprintCoordinator.shutdown()
        streamingEngine.release()
        engine.release()
        background.shutdownNow()
        super.onDestroy()
    }

    override fun onStart() {
        super.onStart()
        audioManager.registerAudioDeviceCallback(audioDeviceCallback, mainHandler)
        refreshAudioInputDevices(requestBluetoothPermission = false)
    }

    override fun onStop() {
        audioManager.unregisterAudioDeviceCallback(audioDeviceCallback)
        super.onStop()
    }

    companion object {
        private const val PREFERENCES = "asr-preferences"
        private const val BACKEND_KEY = "asr-backend"
        private const val GPU_MODE_KEY = "asr-gpu-mode"
        private const val GPU_LOW_PRIO_KEY = "asr-gpu-low-prio"
        private const val CPU_MODE_KEY = "cpu-mode"
        private const val CPU_THREADS_KEY = "cpu-threads"
        private const val AUDIO_INPUT_DEVICE_KEY = "audio-input-device"
        private const val VP_GPU_MODE_KEY = "vp-gpu-mode"
    }
}
