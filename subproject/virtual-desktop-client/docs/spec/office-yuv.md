# WPF 与 Android 客户端 · 办公色度分档

```text
normalize(value) = lookup(value, economy -> 420, balanced -> 422, lossless -> 444, default economy)
ready.officeYuv = allowedOffice && protocol == 2
start.data = ready.officeYuv ? YuvExtensions : Extensions
if request.data != YuvExtensions:
    preserveLegacyEncoderAndDecoder()
for region in changedOrDueRegions():
    if allSourcePixelsMatch(previousAck) && alignedChroma && sourceSettled:
        send Copy(previousAck, sourceOrigin)
        continue
    for tile in selectedMask(region):
        if mode == 444:
            U = B - G, V = R - G, Y = G + ((U + V) >> 2)
            store(Y, U, V, fourthByte)
        else:
            store(fullRangeLuma, meanChroma(validPixelsInCell(mode)))
    flags = storage(raw/deflate/sub/solid) | previewLevel << 2 | optionalVaryingX << 5
    choose bounded compressed or stored planes
    if busyAndLarge && mode != 444 && previewSmaller:
        level = min(6, (economy ? 3 : 2) + pressure)
        compute mean and quantized difference at steps 1, 2, 4 per plane
        if previewCompressedBytes * 10 < originalBytes * 9:
            send sameSamplingPreview(), markDue()
        else send originalPlanes()
    else:
        send fullPrecisionOfMode(), clearDueIfWholeRegion()
on receive:
    validate stream, sequence, tier, mask, header and decoded size from tile geometry
    decode selected planes or aligned Copy from immutable previous frame
    reject overflow, truncation, invalid preview and mixed codecs
    present only complete frame, report actual sampling, acknowledge or resync
```

```text
if isolatedFusionEvidence && isOffice:
    prefix = tierLabel + (actualSampling ? " " + actualSampling : "")
    waitFor(metrics beginsWith prefix + separator + width × height + separator)
    saveDrawerOnly()
```

```text
on isolatedDesktopWindow:
    for origin, expected in [(Devices, economy), (Forward, balanced)]:
        connect(origin), selectOfficeTransport()
        assert officeVisible && !videoEncoderVisible && tiers.count == 3
        assert selectedLabel == label(expected) && requestedTier == expected
        for tier in [economy, lossless, balanced]:
            select(tier)
            assert requestedTier == tier && read(preferences).OfficeTier == tier
        disconnect()
```

[设计](../design/office-yuv.md) · [实机验收](../self-test.md#devices-yuv)
