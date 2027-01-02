# 办公 ClearCodec + RemoteFX 传输 · 宿主插件伪代码

```text
ready.officeRfx = allowedOffice && protocol == 2
start.data = ready.officeRfx ? ClearRfxExtensions
           : ready.officeYuv ? YuvExtensions
           : Extensions

on Reset(firstFrame || sizeChanged || office.sync):
    clearCodecState.Reset()
    repair.Clear()

for region in changedOrDueRegions():
    if Solid(region):
        send Solid(4 bytes)
        clearRepairIfWhole(region)
        continue
    if Copy(previousAck, region, requireSettled=true, alignChroma=false):
        send Copy(sourceOrigin)
        clearRepair(region)
        continue

    if tier == lossless:
        if !looksLikeTextOrUi(region, mask):
            rfx = encodeRemoteFxLossless(region, mask, keepAlpha=true)
            if rfx.bytes <= rawSize * 55 / 100: send rfx
            else: send smaller(rfx, encodeYuv444(region, mask))
            clearRepairIfWhole(region)
            continue
        clear = encodeClearCodec(region, mask, keepAlpha=true)
        if clear.bytes <= rawSize * 35 / 100:
            send clear
        else:
            rfx = encodeRemoteFxLossless(region, mask, keepAlpha=true)
            yuv = encodeYuv444(region, mask)
            send smallest(clear, rfx, yuv)
        clearRepairIfWhole(region)
        continue

    classify = sampleRegionContent(region, mask) // 低色数/高零差分 -> uiText, 否则 -> photoComplex
    if classify == uiText:
        clear = encodeClearCodec(region, mask, keepAlpha=false)
        if clear.bytes < minBytes || clear.bytes * 100 <= rawSize * 35:
            send clear
            clearRepairIfWhole(region)
            continue

    activePreview = !fixing && changedRatio >= profile.ChangedPercent
    quantPreset = selectQuantPreset(tier, activePreview, pressure)
    rfx = encodeRemoteFx(region, mask, quantPreset, isPreview=activePreview)
    if clear != null && clear.bytes <= rfx.bytes:
        send clear
        clearRepairIfWhole(region)
    else:
        send rfx
        if activePreview:
            repair[region] = now + profile.Settle
        else if wholeRegion(mask):
            repair[region] = 0
```

## ClearCodec 块编码伪代码

```text
header: flags (bit0=resetCache, bit1=keepAlpha, bit2=constAlpha, bit3=deflated, bits4..7=0)
        [if lossless && !keepAlpha: constantX (1B)]
        [if deflated: rawBodyLen (2B) + deflate(body)]
for each tile in mask:
    if hit = cache.FindExact(tilePixels, w, h):
        write tileHeader(mode=CacheHit), ushort(hit.slot)
        continue
    if isSolidTile(tilePixels):
        write tileHeader(mode=Solid), BGR[X]
        continue
    bandRlex = encodeDominantColorBandAndRlex(tilePixels, w, h, keepAlpha)
    bandPacked = (uniqueColors <= 16) ? encodeBandBitPacked(1/2/4-bit) : inf
    fallback = encodeSubFilterDeflate(tilePixels, w, h, keepAlpha)
    choose smallest(bandRlex, bandPacked, fallback, raw)
    write tileHeader(mode | StoreFlag), payload
    stageTileForCommit(tilePixels, w, h)
if regionBody >= 48 && deflate(regionBody) < regionBody:
    wrap with FlagDeflated
// 仅确认发出 ClearCodec 块后 CommitStaged，否则 DiscardStaged 保证双端缓存同步
```

## RemoteFX 块编码伪代码

```text
header: flags (bits0..2=quantPreset, bit3=isPreview, bit4=rlgr3, bit5=keepAlpha, bits6..7=0)
        [if quantPreset == 0 && !keepAlpha: constantX (1B)]
        quadMask (low 4 bits matching 64x64 quadrants covered by mask)
for each q in 0..3 where (quadMask & (1 << q)) != 0:
    extract 64x64 tile with edge replication when area < 64
    if quantPreset == 0:
        forwardRCT(tile -> Y, Cb, Cr)
        dwt53_3level(Y, Cb, Cr) // 无移位
    else:
        forwardYCbCrQ5(tile -> Y, Cb, Cr)
        dwt53_3level(Y, Cb, Cr)
        quantizeSubbands(Y, Cb, Cr, quantTable[quantPreset])
    dpcmLL3(Y, Cb, Cr)
    yBytes  = rlgrEncode(Y,  rlgr3)
    cbBytes = rlgrEncode(Cb, rlgr3)
    crBytes = rlgrEncode(Cr, rlgr3)
    write ushort(yLen), ushort(cbLen), ushort(crLen), yBytes, cbBytes, crBytes
    if keepAlpha:
        write alphaPayload(tileAlpha)
```

[设计](../design/office-clear-rfx.md) · [任务](../task/20261230_1845_办公ClearCodec与RemoteFX传输.md)
