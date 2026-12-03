const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const voiceprintSource = fs.readFileSync(
    path.join(projectRoot, 'src/apps/android-display/app/src/main/java/com/aasc/display/VoiceprintEngine.kt'),
    'utf8'
);

test('正式APK声纹只创建GPU提取器，分割层不再隐藏第二份CPU embedding', () => {
    assert.match(voiceprintSource, /GpuAudioNative\.createVoiceprint\(embeddingModel,/);
    assert.match(voiceprintSource, /GpuSpeakerDiarizer\(segmentationModel\)/);
    assert.doesNotMatch(voiceprintSource, /SpeakerEmbeddingExtractor\(|OfflineSpeakerDiarization\(/);
});
