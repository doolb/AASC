#pragma once
#include "onnx_loader.h"
#include <cstdint>
#include <string>
#include <vector>

class SenseVoiceFrontend {
public:
    explicit SenseVoiceFrontend(const SenseVoiceMetadata& meta);

    // Extract LFR + CMVN features [T_raw, 560] from 16 kHz mono float PCM in [-1, 1].
    // Returns T_raw (number of LFR frames).
    uint32_t compute(const float* samples, size_t num_samples, std::vector<float>& out_feats) const;

    int32_t resolve_language(const std::string& lang) const;
    int32_t resolve_text_norm(bool use_itn) const;

private:
    SenseVoiceMetadata meta_;
    static constexpr int SAMPLE_RATE = 16000;
    static constexpr int FRAME_LEN = 400;   // 25 ms
    static constexpr int FRAME_SHIFT = 160; // 10 ms
    static constexpr int N_FFT = 512;
    static constexpr int NUM_MEL = 80;

    float window_[FRAME_LEN];
    struct MelBin {
        int start_bin;
        std::vector<float> weights;
    };
    MelBin mel_bins_[NUM_MEL];
};

class VoiceprintFrontend {
public:
    VoiceprintFrontend();

    // Extract 80-dim Kaldi Fbank (Povey window, normalize_samples=1) + global-mean CMN
    // matching sherpa-onnx 3D-Speaker ERes2Net SpeakerEmbeddingExtractor.
    // Returns number of frames T (out_feats has shape [T, 80]).
    uint32_t compute(const float* samples, size_t num_samples, std::vector<float>& out_feats) const;

private:
    static constexpr int SAMPLE_RATE = 16000;
    static constexpr int FRAME_LEN = 400;   // 25 ms
    static constexpr int FRAME_SHIFT = 160; // 10 ms
    static constexpr int N_FFT = 512;
    static constexpr int NUM_MEL = 80;

    float window_[FRAME_LEN];
    struct MelBin {
        int start_bin;
        std::vector<float> weights;
    };
    MelBin mel_bins_[NUM_MEL];
};

class SenseVoiceTokenizer {
public:
    bool load(const std::string& tokens_path);
    std::string decode_ctc(const float* logits, uint32_t T_out, uint32_t vocab_size) const;
    std::string decode_ids(const int32_t* ids, uint32_t T_out) const;

private:
    std::vector<std::string> id_to_token_;
};
