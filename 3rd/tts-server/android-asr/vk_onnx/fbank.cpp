#include "fbank.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>

namespace {

constexpr double kPi = 3.14159265358979323846;

inline float hz_to_mel(float hz) {
    return 1127.0f * std::log(1.0f + hz / 700.0f);
}

// In-place iterative radix-2 Cooley-Tukey FFT (N = 512)
void fft512(float* re, float* im) {
    const int N = 512;
    // Bit-reversal permutation
    int j = 0;
    for (int i = 1; i < N; i++) {
        int bit = N >> 1;
        while (j & bit) { j ^= bit; bit >>= 1; }
        j ^= bit;
        if (i < j) {
            std::swap(re[i], re[j]);
            std::swap(im[i], im[j]);
        }
    }
    for (int len = 2; len <= N; len <<= 1) {
        double ang = -2.0 * kPi / len;
        float wlen_r = static_cast<float>(std::cos(ang));
        float wlen_i = static_cast<float>(std::sin(ang));
        int half = len >> 1;
        for (int i = 0; i < N; i += len) {
            float wr = 1.0f, wi = 0.0f;
            for (int k = 0; k < half; k++) {
                float ur = re[i + k], ui = im[i + k];
                float vr = re[i + k + half] * wr - im[i + k + half] * wi;
                float vi = re[i + k + half] * wi + im[i + k + half] * wr;
                re[i + k] = ur + vr;
                im[i + k] = ui + vi;
                re[i + k + half] = ur - vr;
                im[i + k + half] = ui - vi;
                float nwr = wr * wlen_r - wi * wlen_i;
                wi = wr * wlen_i + wi * wlen_r;
                wr = nwr;
            }
        }
    }
}

} // namespace

SenseVoiceFrontend::SenseVoiceFrontend(const SenseVoiceMetadata& meta) : meta_(meta) {
    // Kaldi Hamming window: 0.54 - 0.46 * cos(2*pi*n / (N - 1))
    for (int i = 0; i < FRAME_LEN; i++) {
        window_[i] = static_cast<float>(0.54 - 0.46 * std::cos(2.0 * kPi * i / (FRAME_LEN - 1)));
    }

    // Kaldi triangular Mel filterbank (low_freq = 20 Hz, high_freq = 8000 Hz, 80 bins)
    float mel_low = hz_to_mel(20.0f);
    float mel_high = hz_to_mel(SAMPLE_RATE * 0.5f);
    float mel_delta = (mel_high - mel_low) / (NUM_MEL + 1);
    float fft_bin_width = static_cast<float>(SAMPLE_RATE) / N_FFT;
    int num_fft_bins = N_FFT / 2;

    for (int b = 0; b < NUM_MEL; b++) {
        float left_mel = mel_low + b * mel_delta;
        float center_mel = mel_low + (b + 1) * mel_delta;
        float right_mel = mel_low + (b + 2) * mel_delta;

        int first = -1, last = -1;
        std::vector<float> tmp(num_fft_bins + 1, 0.0f);
        for (int k = 0; k < num_fft_bins; k++) {
            float mel = hz_to_mel(fft_bin_width * k);
            if (mel > left_mel && mel < right_mel) {
                float w = (mel <= center_mel)
                    ? (mel - left_mel) / (center_mel - left_mel)
                    : (right_mel - mel) / (right_mel - center_mel);
                tmp[k] = w;
                if (first == -1) first = k;
                last = k;
            }
        }
        if (first < 0) {
            mel_bins_[b].start_bin = 0;
            mel_bins_[b].weights.clear();
        } else {
            mel_bins_[b].start_bin = first;
            mel_bins_[b].weights.assign(tmp.begin() + first, tmp.begin() + last + 1);
        }
    }
}

uint32_t SenseVoiceFrontend::compute(const float* samples, size_t num_samples, std::vector<float>& out_feats) const {
    out_feats.clear();
    if (num_samples < FRAME_LEN) return 0;

    int num_frames = static_cast<int>(1 + (num_samples - FRAME_LEN) / FRAME_SHIFT);
    float scale = (meta_.normalize_samples == 0) ? 32768.0f : 1.0f;

    std::vector<float> fbank(size_t(num_frames) * NUM_MEL);
    float re[N_FFT], im[N_FFT], power[N_FFT / 2 + 1];

    for (int f = 0; f < num_frames; f++) {
        const float* frame_in = samples + size_t(f) * FRAME_SHIFT;
        float mean = 0.0f;
        for (int i = 0; i < FRAME_LEN; i++) {
            re[i] = frame_in[i] * scale;
            mean += re[i];
        }
        mean /= FRAME_LEN;

        // Remove DC offset
        for (int i = 0; i < FRAME_LEN; i++) re[i] -= mean;

        // Pre-emphasis (0.97) in reverse order (Kaldi convention)
        for (int i = FRAME_LEN - 1; i > 0; i--) {
            re[i] -= 0.97f * re[i - 1];
        }
        re[0] -= 0.97f * re[0];

        // Hamming window + zero pad to 512
        for (int i = 0; i < FRAME_LEN; i++) re[i] *= window_[i];
        memset(re + FRAME_LEN, 0, (N_FFT - FRAME_LEN) * sizeof(float));
        memset(im, 0, N_FFT * sizeof(float));

        fft512(re, im);

        for (int k = 0; k <= N_FFT / 2; k++) {
            power[k] = re[k] * re[k] + im[k] * im[k];
        }

        float* dst = fbank.data() + size_t(f) * NUM_MEL;
        for (int b = 0; b < NUM_MEL; b++) {
            float e = 0.0f;
            int s = mel_bins_[b].start_bin;
            const auto& ws = mel_bins_[b].weights;
            for (size_t j = 0; j < ws.size(); j++) {
                e += power[s + j] * ws[j];
            }
            dst[b] = std::log(std::max(e, 1.1920928955078125e-7f));
        }
    }

    // Apply LFR (window_size=7, window_shift=6) matching sherpa-onnx SenseVoice:
    // out_num_frames = (T - w) / s + 1 (sherpa-onnx offline-recognizer-sense-voice-impl.h)
    int W = meta_.lfr_window_size;
    int S = meta_.lfr_window_shift;
    if (num_frames < W) {
        // Pad short utterance to at least 1 LFR frame
        out_feats.resize(size_t(W) * NUM_MEL);
        for (int w = 0; w < W; w++) {
            int src_f = std::min(w, num_frames - 1);
            memcpy(out_feats.data() + size_t(w) * NUM_MEL, fbank.data() + size_t(src_f) * NUM_MEL, NUM_MEL * sizeof(float));
        }
        int dim = W * NUM_MEL;
        if (meta_.neg_mean.size() == size_t(dim) && meta_.inv_stddev.size() == size_t(dim)) {
            for (int d = 0; d < dim; d++) {
                out_feats[d] = (out_feats[d] + meta_.neg_mean[d]) * meta_.inv_stddev[d];
            }
        }
        return 1;
    }

    int out_T = (num_frames - W) / S + 1;
    int dim = W * NUM_MEL; // 560
    out_feats.resize(size_t(out_T) * dim);

    bool has_cmvn = (meta_.neg_mean.size() == size_t(dim) && meta_.inv_stddev.size() == size_t(dim));
    for (int t = 0; t < out_T; t++) {
        float* dst = out_feats.data() + size_t(t) * dim;
        const float* src = fbank.data() + size_t(t * S) * NUM_MEL;
        memcpy(dst, src, size_t(dim) * sizeof(float));
        if (has_cmvn) {
            for (int d = 0; d < dim; d++) {
                dst[d] = (dst[d] + meta_.neg_mean[d]) * meta_.inv_stddev[d];
            }
        }
    }
    return static_cast<uint32_t>(out_T);
}

int32_t SenseVoiceFrontend::resolve_language(const std::string& lang) const {
    if (lang == "zh") return meta_.lang_zh;
    if (lang == "en") return meta_.lang_en;
    if (lang == "yue") return meta_.lang_yue;
    if (lang == "ja") return meta_.lang_ja;
    if (lang == "ko") return meta_.lang_ko;
    return meta_.lang_auto;
}

int32_t SenseVoiceFrontend::resolve_text_norm(bool use_itn) const {
    return use_itn ? meta_.with_itn : meta_.without_itn;
}

VoiceprintFrontend::VoiceprintFrontend() {
    // Kaldi Povey window (kaldi-native-fbank default for sherpa-onnx SpeakerEmbeddingExtractor):
    // pow(0.5 - 0.5 * cos(2*pi*n / (N - 1)), 0.85)
    for (int i = 0; i < FRAME_LEN; i++) {
        double hann = 0.5 - 0.5 * std::cos(2.0 * kPi * i / (FRAME_LEN - 1));
        window_[i] = static_cast<float>(std::pow(std::max(hann, 0.0), 0.85));
    }

    // Kaldi triangular Mel filterbank matching sherpa-onnx FeatureExtractorConfig:
    // low_freq = 20 Hz, high_freq = -400 (7600 Hz at 16 kHz), 80 bins
    float mel_low = hz_to_mel(20.0f);
    float mel_high = hz_to_mel(SAMPLE_RATE * 0.5f - 400.0f);
    float mel_delta = (mel_high - mel_low) / (NUM_MEL + 1);
    float fft_bin_width = static_cast<float>(SAMPLE_RATE) / N_FFT;
    int num_fft_bins = N_FFT / 2;

    for (int b = 0; b < NUM_MEL; b++) {
        float left_mel = mel_low + b * mel_delta;
        float center_mel = mel_low + (b + 1) * mel_delta;
        float right_mel = mel_low + (b + 2) * mel_delta;

        int first = -1, last = -1;
        std::vector<float> tmp(num_fft_bins + 1, 0.0f);
        for (int k = 0; k < num_fft_bins; k++) {
            float mel = hz_to_mel(fft_bin_width * k);
            if (mel > left_mel && mel < right_mel) {
                float w = (mel <= center_mel)
                    ? (mel - left_mel) / (center_mel - left_mel)
                    : (right_mel - mel) / (right_mel - center_mel);
                tmp[k] = w;
                if (first == -1) first = k;
                last = k;
            }
        }
        if (first < 0) {
            mel_bins_[b].start_bin = 0;
            mel_bins_[b].weights.clear();
        } else {
            mel_bins_[b].start_bin = first;
            mel_bins_[b].weights.assign(tmp.begin() + first, tmp.begin() + last + 1);
        }
    }
}

uint32_t VoiceprintFrontend::compute(const float* samples, size_t num_samples, std::vector<float>& out_feats) const {
    out_feats.clear();
    if (!samples || num_samples == 0) return 0;

    // snip_edges = false (sherpa-onnx OnlineFbank default): num_frames = (N + shift/2) / shift
    int n = static_cast<int>(num_samples);
    int num_frames = (n + FRAME_SHIFT / 2) / FRAME_SHIFT;
    if (num_frames <= 0) return 0;

    out_feats.resize(size_t(num_frames) * NUM_MEL);
    float re[N_FFT], im[N_FFT], power[N_FFT / 2 + 1];
    double bin_sum[NUM_MEL] = {};

    for (int f = 0; f < num_frames; f++) {
        int start = f * FRAME_SHIFT + FRAME_SHIFT / 2 - FRAME_LEN / 2;
        float mean = 0.0f;
        for (int i = 0; i < FRAME_LEN; i++) {
            int idx = start + i;
            if (idx < 0) idx = -idx - 1;
            if (idx >= n) idx = 2 * n - idx - 1;
            idx = std::max(0, std::min(n - 1, idx));
            re[i] = samples[idx]; // normalize_samples = 1 -> keep [-1, 1]
            mean += re[i];
        }
        mean /= FRAME_LEN;

        // Remove DC offset
        for (int i = 0; i < FRAME_LEN; i++) re[i] -= mean;

        // Pre-emphasis (0.97)
        for (int i = FRAME_LEN - 1; i > 0; i--) {
            re[i] -= 0.97f * re[i - 1];
        }
        re[0] -= 0.97f * re[0];

        // Povey window + zero pad to 512
        for (int i = 0; i < FRAME_LEN; i++) re[i] *= window_[i];
        memset(re + FRAME_LEN, 0, (N_FFT - FRAME_LEN) * sizeof(float));
        memset(im, 0, N_FFT * sizeof(float));

        fft512(re, im);

        for (int k = 0; k <= N_FFT / 2; k++) {
            power[k] = re[k] * re[k] + im[k] * im[k];
        }

        float* dst = out_feats.data() + size_t(f) * NUM_MEL;
        for (int b = 0; b < NUM_MEL; b++) {
            float e = 0.0f;
            int s = mel_bins_[b].start_bin;
            const auto& ws = mel_bins_[b].weights;
            for (size_t j = 0; j < ws.size(); j++) {
                e += power[s + j] * ws[j];
            }
            float val = std::log(std::max(e, 1.1920928955078125e-7f));
            dst[b] = val;
            bin_sum[b] += val;
        }
    }

    // global-mean CMN (3D-Speaker feature_normalize_type = "global-mean")
    float inv_T = 1.0f / static_cast<float>(num_frames);
    float bin_mean[NUM_MEL];
    for (int b = 0; b < NUM_MEL; b++) {
        bin_mean[b] = static_cast<float>(bin_sum[b]) * inv_T;
    }
    for (int f = 0; f < num_frames; f++) {
        float* dst = out_feats.data() + size_t(f) * NUM_MEL;
        for (int b = 0; b < NUM_MEL; b++) {
            dst[b] -= bin_mean[b];
        }
    }
    return static_cast<uint32_t>(num_frames);
}

bool SenseVoiceTokenizer::load(const std::string& tokens_path) {
    std::ifstream f(tokens_path);
    if (!f) return false;
    id_to_token_.clear();
    std::string line;
    while (std::getline(f, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        size_t pos = line.rfind(' ');
        if (pos == std::string::npos) continue;
        int id = atoi(line.c_str() + pos + 1);
        std::string tok = line.substr(0, pos);
        if (id >= 0) {
            if (static_cast<size_t>(id) >= id_to_token_.size()) {
                id_to_token_.resize(size_t(id) + 1);
            }
            id_to_token_[size_t(id)] = std::move(tok);
        }
    }
    return !id_to_token_.empty();
}

std::string SenseVoiceTokenizer::decode_ids(const int32_t* ids, uint32_t T_out) const {
    std::string raw;
    int prev = -1;
    uint32_t start_t = (T_out > 4u) ? 4u : 0u;
    for (uint32_t t = start_t; t < T_out; t++) {
        int best = ids[t];
        if (best != prev && best != 0 && best >= 0 && static_cast<size_t>(best) < id_to_token_.size()) {
            const std::string& tok = id_to_token_[size_t(best)];
            if (tok.size() >= 4 && tok[0] == '<' && tok[1] == '|' && tok[tok.size() - 2] == '|' && tok[tok.size() - 1] == '>') {
                // Skip SenseVoice meta tags like <|zh|>, <|NEUTRAL|>, <|Speech|>, <|withitn|>
            } else {
                raw += tok;
            }
        }
        prev = best;
    }

    // Replace SentencePiece U+2581 (\xe2\x96\x81) with ASCII space
    std::string out;
    out.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); ) {
        if (i + 2 < raw.size() &&
            static_cast<uint8_t>(raw[i]) == 0xE2 &&
            static_cast<uint8_t>(raw[i + 1]) == 0x96 &&
            static_cast<uint8_t>(raw[i + 2]) == 0x81) {
            out.push_back(' ');
            i += 3;
        } else {
            out.push_back(raw[i++]);
        }
    }

    // Trim leading/trailing whitespace
    size_t l = 0;
    while (l < out.size() && (out[l] == ' ' || out[l] == '\t' || out[l] == '\n')) l++;
    size_t r = out.size();
    while (r > l && (out[r - 1] == ' ' || out[r - 1] == '\t' || out[r - 1] == '\n')) r--;
    return out.substr(l, r - l);
}

std::string SenseVoiceTokenizer::decode_ctc(const float* logits, uint32_t T_out, uint32_t vocab_size) const {
    std::vector<int32_t> ids(T_out, 0);
    uint32_t start_t = (T_out > 4u) ? 4u : 0u;
    for (uint32_t t = start_t; t < T_out; t++) {
        const float* row = logits + size_t(t) * vocab_size;
        int best = 0;
        float best_v = row[0];
        for (uint32_t j = 1; j < vocab_size; j++) {
            if (row[j] > best_v) {
                best_v = row[j];
                best = static_cast<int>(j);
            }
        }
        ids[t] = best;
    }
    return decode_ids(ids.data(), T_out);
}
