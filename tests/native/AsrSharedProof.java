package com.aasc.display;

import com.k2fsa.sherpa.onnx.*;
import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

// 在 app_process 的独立进程测试真实 AAR，不安装 APK、不修改显示端配置。
public class AsrSharedProof {
    static String directory;
    static float[] audio;

    static String read(String file) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[8192]; int count;
            while ((count = in.read(buffer)) >= 0) out.write(buffer, 0, count);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    static float[] wav(String file) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[8192]; int count;
            while ((count = in.read(buffer)) >= 0) out.write(buffer, 0, count);
        }
        byte[] bytes = out.toByteArray();
        ByteBuffer b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        if (b.getInt(0) != 0x46464952 || b.getInt(8) != 0x45564157) throw new IOException("需要 WAV");
        boolean supported = false;
        for (int offset = 12; offset + 8 <= bytes.length;) {
            int type = b.getInt(offset), size = b.getInt(offset + 4);
            if (size < 0 || (long)offset + 8 + size > bytes.length) throw new IOException("损坏 WAV");
            if (type == 0x20746d66 && size >= 16) {
                supported = b.getShort(offset + 8) == 1 && b.getShort(offset + 10) == 1
                    && b.getInt(offset + 12) == 16000 && b.getShort(offset + 22) == 16;
            }
            if (type == 0x61746164) {
                if (!supported) throw new IOException("需要16kHz单声道PCM16 WAV");
                float[] pcm = new float[size / 2];
                for (int i = 0; i < pcm.length; ++i) pcm[i] = b.getShort(offset + 8 + i * 2) / 32768f;
                return pcm;
            }
            offset += 8 + size + (size & 1);
        }
        throw new IOException("WAV没有PCM数据");
    }

    static JSONObject memory() throws Exception {
        JSONObject result = new JSONObject();
        String mappings;
        try { mappings = read("/proc/self/smaps_rollup"); }
        catch (FileNotFoundException oldKernel) { mappings = read("/proc/self/smaps"); }
        long pss = 0;
        for (String line : mappings.split("\n")) {
            if (line.startsWith("Pss:")) pss += Long.parseLong(line.replaceAll("[^0-9]", ""));
        }
        result.put("pssKiB", pss);
        try { result.put("sharedWeights", new JSONObject(AsrSharedWeights.nativeSnapshot())); }
        catch (UnsatisfiedLinkError error) { result.put("sharedWeights", new JSONObject().put("available", false)); }
        return result;
    }

    static JSONArray threads() throws Exception {
        JSONArray result = new JSONArray();
        File[] tasks = new File("/proc/self/task").listFiles();
        if (tasks == null) throw new IOException("读取线程列表失败");
        for (File task : tasks) {
            JSONObject thread = new JSONObject().put("tid", task.getName());
            try {
                for (String line : read(task + "/status").split("\n")) {
                    if (line.startsWith("Name:")) thread.put("name", line.substring(5).trim());
                    if (line.startsWith("Cpus_allowed_list:")) thread.put("cpus", line.substring(18).trim());
                }
                result.put(thread);
            } catch (FileNotFoundException ignored) { /* 线程可能在读取时退出 */ }
        }
        return result;
    }

    static class Worker implements AutoCloseable {
        final String name;
        final ExecutorService executor;
        OfflineRecognizer recognizer;

        Worker(String name, long mask, int count) throws Exception {
            this.name = name;
            executor = Executors.newSingleThreadExecutor(r -> new Thread(r, name));
            try {
                executor.submit(() -> {
                if (!CpuAffinity.nativeApplyCurrentThread(mask)) throw new IllegalStateException("绑定失败");
                recognizer = createRecognizer(directory + "/model.onnx", count);
                decode(new float[1600]);
                return null;
                }).get(90, TimeUnit.SECONDS);
                System.out.println(new JSONObject().put("event", "initialized").put("worker", name)
                    .put("numThreads", count).put("memory", memory()).put("threads", threads()));
            } catch (Exception error) {
                executor.shutdownNow();
                throw error;
            }
        }

        String decode(float[] samples) {
            OfflineStream stream = recognizer.createStream();
            try {
                stream.acceptWaveform(samples, 16000); recognizer.decode(stream);
                return recognizer.getResult(stream).getText().trim();
            } finally { stream.release(); }
        }

        Future<JSONObject> recognize() {
            return executor.submit(() -> {
                long started = System.nanoTime();
                String text = decode(audio);
                return new JSONObject().put("worker", name).put("text", text)
                    .put("elapsedMs", (System.nanoTime() - started) / 1_000_000.0);
            });
        }

        public void close() {
            if (recognizer != null) recognizer.release();
            executor.shutdown();
        }
    }

    static OfflineRecognizer createRecognizer(String modelPath, int count) {
        OfflineSenseVoiceModelConfig sense = new OfflineSenseVoiceModelConfig();
        sense.setModel(modelPath); sense.setLanguage("auto"); sense.setUseInverseTextNormalization(true);
        OfflineModelConfig model = new OfflineModelConfig();
        model.setSenseVoice(sense); model.setTokens(directory + "/tokens.txt"); model.setNumThreads(count); model.setProvider("cpu");
        OfflineRecognizerConfig config = new OfflineRecognizerConfig(); config.setModelConfig(model);
        return new OfflineRecognizer(null, config);
    }

    static void verifySharing(int models) throws Exception {
        JSONObject snapshot = new JSONObject(AsrSharedWeights.nativeSnapshot());
        if (!snapshot.getBoolean("available") || snapshot.getInt("modelCount") != models
                || (models > 0 && snapshot.getLong("initializerBytes") == 0)) {
            throw new IllegalStateException("共享权重状态与实际生命周期不符: " + snapshot);
        }
    }

    public static void main(String[] args) {
        try { run(args); }
        catch (Throwable error) { error.printStackTrace(System.err); System.exit(1); }
    }

    static void run(String[] args) throws Exception {
        directory = args[0];
        System.load(directory + "/libonnxruntime.so");
        System.load(directory + "/libsherpa-onnx-jni.so");
        System.load(directory + "/libcpu_affinity.so");
        if (args.length > 4 && args[4].equals("shared")) {
            String invalid = directory + "/invalid.onnx";
            try (FileOutputStream file = new FileOutputStream(invalid)) { file.write(0); }
            boolean rejected = false;
            try { createRecognizer(invalid, 1).release(); }
            catch (RuntimeException expected) { rejected = true; }
            if (!rejected) throw new AssertionError("损坏模型未抛出可处理的Java异常");
            System.out.println(new JSONObject().put("event", "invalid_model_rejected"));
        }
        audio = wav(directory + "/sample.wav");
        long bigMask = Long.parseLong(args[1]), littleMask = Long.parseLong(args[2]);
        int littleThreads = Integer.parseInt(args[3]);
        boolean shared = args.length > 4 && args[4].equals("shared");
        String groups = args.length > 5 ? args[5] : "both";
        if (!groups.equals("both")) {
            boolean onlyBig = groups.equals("big");
            try (Worker worker = new Worker(onlyBig ? "asr-big" : "asr-little",
                    onlyBig ? bigMask : littleMask, onlyBig ? 1 : littleThreads)) {
                if (shared) verifySharing(1);
                for (int round = 0; round < 3; ++round) System.out.println(worker.recognize().get(60, TimeUnit.SECONDS));
            }
            if (shared) verifySharing(0);
            System.out.println(new JSONObject().put("event", "closed").put("memory", memory()));
            return;
        }
        try (Worker big = new Worker("asr-big", bigMask, 1);
             Worker little = new Worker("asr-little", littleMask, littleThreads)) {
            if (shared) verifySharing(1);
            System.out.println(new JSONObject().put("event", "loaded").put("memory", memory()).put("threads", threads()));
            for (int round = 0; round < 3; ++round) {
                System.out.println(big.recognize().get(60, TimeUnit.SECONDS));
                System.out.println(little.recognize().get(60, TimeUnit.SECONDS));
            }
            Future<JSONObject> first = big.recognize(), second = little.recognize();
            System.out.println(new JSONObject().put("event", "concurrent").put("big", first.get(60, TimeUnit.SECONDS))
                .put("little", second.get(60, TimeUnit.SECONDS)).put("memory", memory()));
        }
        if (shared) verifySharing(0);
        System.out.println(new JSONObject().put("event", "closed").put("memory", memory()));
    }
}

class AsrSharedWeights { public static native String nativeSnapshot(); }
class CpuAffinity { public static native boolean nativeApplyCurrentThread(long mask); }
