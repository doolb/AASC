# 办公 ClearCodec + RemoteFX 传输 · WPF 与 Android 客户端伪代码

```text
mode = ready.officeRfx ? ClearRfx
     : ready.officeYuv ? Yuv
     : Legacy

start.data = mode switch {
    ClearRfx => ClearRfxExtensions,
    Yuv      => YuvExtensions,
    _        => Extensions
}

on OfficeCanvas.Apply(part):
    if part.Reset && number == 0 && !gap:
        clearCodecState.Reset()
    validate(stream, sequence, number, area, mask)
    on Render(area, block):
        if mode == ClearRfx:
            allow only { Solid, Copy, ClearCodec, RemoteFx, (lossless ? Yuv444 : none) }
        else:
            reject ClearCodec and RemoteFx
        switch block.Format:
            case ClearCodec:
                decodeClearCodec(block.Data, area, mask, lossless, clearCodecState, scratch)
                area.CopyTiles(mask, Pixels, Width * 4, scratch, write=true)
                Sampling ??= lossless ? "Clear+RFX 无损" : "Clear+RFX"
                ClearBlocks++
                ExactBlocks++
            case RemoteFx:
                decodeRemoteFx(block.Data, area, mask, lossless, Pixels, Width * 4, out isPreview)
                Sampling ??= lossless ? "Clear+RFX 无损" : "Clear+RFX"
                RfxBlocks++
                if isPreview: RfxPreviews++
                else if lossless: ExactBlocks++
            case Copy:
                copyFromPreviousImmutableFrame(sourcePixels -> Pixels) // ClearRfx 不限偶像素
            case Solid / Yuv444:
                renderAsExisting()
```

[设计](../design/office-clear-rfx.md) · [任务](../task/20261230_1845_办公ClearCodec与RemoteFX传输.md)
