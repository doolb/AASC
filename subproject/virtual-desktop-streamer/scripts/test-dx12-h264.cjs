const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const run = promisify(execFile);

async function main() {
    const directory = path.resolve(process.argv[2] || path.join(__dirname, '../artifacts/dx12-h264-fixtures'));
    const ffmpeg = process.env.DX12_PROBE_FFMPEG || 'ffmpeg';
    const ffprobe = process.env.DX12_PROBE_FFPROBE || 'ffprobe';
    const reportPath = path.join(directory, 'decode-report.json');
    await fs.writeFile(reportPath, JSON.stringify({ success: false, stage: 'running' }));
    try {
        const files = (await fs.readdir(directory)).filter(name => name.endsWith('.h264')).sort();
        if (!files.length) throw new Error('no H264 files found');
        const cases = [];
        for (const name of files) {
            const source = path.join(directory, name);
            const decoded = source + '.decoded.i420';
            const metadata = JSON.parse((await fs.readFile(source.replace(/\.h264$/, '.json'), 'utf8')).replace(/^\uFEFF/, ''));
            await run(ffmpeg, ['-v', 'error', '-xerror', '-err_detect', 'explode', '-i', source,
                '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-y', decoded], { timeout: 60000 });
            const { stdout } = await run(ffprobe, ['-v', 'error', '-count_frames', '-show_frames', '-select_streams', 'v:0',
                '-show_entries', 'stream=codec_name,profile,width,height,nb_read_frames,color_range,color_space,color_transfer,color_primaries,chroma_location:frame=duration_time,pkt_duration_time,interlaced_frame',
                '-of', 'json', source], { timeout: 60000 });
            const parsed = JSON.parse(stdout), stream = parsed.streams[0];
            if (stream.codec_name !== 'h264' || stream.width !== metadata.width || stream.height !== metadata.height ||
                Number(stream.nb_read_frames) !== metadata.videoFrames || stream.color_range !== 'tv' ||
                stream.color_space !== 'bt709' || stream.color_transfer !== 'bt709' || stream.color_primaries !== 'bt709' ||
                stream.chroma_location !== 'center') throw new Error(`${name}: invalid codec metadata`);
            for (const frame of parsed.frames) {
                const duration = Number(frame.duration_time || frame.pkt_duration_time);
                if (frame.interlaced_frame !== 0 || Math.abs(duration - 1/30) > 0.00001 || !Number.isFinite(duration))
                    throw new Error(`${name}: invalid progressive frame duration`);
            }
            const [expected, actual] = await Promise.all([fs.readFile(source+'.expected.i420'), fs.readFile(decoded)]);
            const length = metadata.width*metadata.height*3/2*metadata.videoFrames;
            if (actual.length !== length || !actual.equals(expected)) throw new Error(`${name}: decoded pixels differ from CPU reference`);
            let quality = null;
            try {
                const original = await fs.readFile(source+'.original.i420');
                if (original.length !== actual.length) throw new Error(`${name}: wrong original size`);
                let squared = 0;
                for (let i=0; i<actual.length; ++i) squared += (actual[i]-original[i])**2;
                const mse = squared/actual.length;
                quality = { mse, psnrDb: mse === 0 ? null : 10*Math.log10(255*255/mse), lossless: mse === 0 };
            } catch (error) { if (error.code !== 'ENOENT') throw error; }
            const encodedBytes = (await fs.stat(source)).size;
            cases.push({ name, success: true, stream, decodedBytes: length, encodedBytes, qp: metadata.qp,
                ipcmBytes: metadata.ipcmBytes, ratioToIpcm: metadata.ipcmBytes ? encodedBytes/metadata.ipcmBytes : null,
                quality, sha256: createHash('sha256').update(actual).digest('hex') });
            console.log(`${name}: ${metadata.videoFrames} decoded frames match CPU reference byte for byte`);
        }
        // 故意截断第一段码流载荷：验证严格解码入口会拒绝损坏码流，不依赖退出0的宽松解码。
        const original = await fs.readFile(path.join(directory, files[0]));
        const damaged = path.join(directory, 'truncated.h264.invalid');
        await fs.writeFile(damaged, original.subarray(0, Math.max(64, Math.floor(original.length/2)-17)));
        let rejected = false;
        try { await run(ffmpeg, ['-v', 'error', '-xerror', '-err_detect', 'explode', '-i', damaged, '-f', 'null', '-'], { timeout: 60000 }); }
        catch (error) {
            if (error.killed || typeof error.code !== 'number') throw error;
            rejected = error.code !== 0;
        }
        if (!rejected) throw new Error('strict decoder accepted deliberately truncated H264 data');
        const version = (await run(ffmpeg, ['-version'])).stdout.split(/\r?\n/)[0];
        await fs.writeFile(reportPath, JSON.stringify({ success: true, scope: 'h264-independent-decoder-reconstruction', decoder: version, cases, truncatedRejected: true }, null, 2)+'\n');
    } catch (error) {
        await fs.writeFile(reportPath, JSON.stringify({ success: false, error: error.message }, null, 2)+'\n');
        throw error;
    }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
