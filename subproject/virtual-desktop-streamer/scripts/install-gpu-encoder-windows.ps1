param([Parameter(Mandatory=$true)][string]$PackagePath,[string]$PluginHome=$env:VD_PLUGIN_HOME,[switch]$Enable)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if(-not $PluginHome){$PluginHome=Join-Path $env:LOCALAPPDATA 'AASC/VirtualDesktopStreamer'}
$config=[IO.File]::ReadAllText((Join-Path $PluginHome 'host.json'))|ConvertFrom-Json
$token=[IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt'))
$port=if($config.port){[int]$config.port}else{38890}
$endpoint='http://127.0.0.1:'+ $port + '/plugins/gpu-encoder'
$headers=@{Authorization=('Bearer '+$token);'X-Content-SHA256'=(Get-FileHash -LiteralPath $PackagePath -Algorithm SHA256).Hash.ToLowerInvariant()}
# 通过现有插件管理流程校验、解压和切换包版本，避免绕过宿主直接改运行目录。
$status=Invoke-RestMethod ($endpoint+'/package') -Method Put -Headers $headers -ContentType 'application/zip' -InFile $PackagePath -TimeoutSec 120
if($Enable){$status=Invoke-RestMethod ($endpoint+'/enable') -Method Post -Headers $headers -ContentType 'application/json' -Body '{"type":"plugin.enable"}' -TimeoutSec 30}
$plugin=@($status.plugins|Where-Object{$_.id -eq 'gpu-encoder'})
if($plugin.Count -ne 1 -or $plugin[0].error -or ($Enable -and -not $plugin[0].running)){throw 'GPU encoder package did not reach requested state'}
$plugin|ConvertTo-Json -Depth 4
