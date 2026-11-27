$ErrorActionPreference='Stop'
# 音频仅在 WebRTC 实机回归显式启动；十秒低幅度音调，使用内存 WAV，不留下录音或文件。
$stream=[IO.MemoryStream]::new();$writer=[IO.BinaryWriter]::new($stream)
try {
    $samples=48000*10;$dataSize=$samples*4
    $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'));$writer.Write([int](36+$dataSize));$writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
    $writer.Write([int]16);$writer.Write([int16]1);$writer.Write([int16]2);$writer.Write([int]48000);$writer.Write([int]192000);$writer.Write([int16]4);$writer.Write([int16]16)
    $writer.Write([Text.Encoding]::ASCII.GetBytes('data'));$writer.Write([int]$dataSize)
    for($i=0;$i -lt $samples;$i++){$value=[int16]([Math]::Sin($i*2*[Math]::PI*440/48000)*1200);$writer.Write($value);$writer.Write($value)}
    $writer.Flush();$stream.Position=0
    $player=[Media.SoundPlayer]::new($stream)
    try{$player.PlaySync()}finally{$player.Dispose()}
}finally{$writer.Dispose();$stream.Dispose()}
