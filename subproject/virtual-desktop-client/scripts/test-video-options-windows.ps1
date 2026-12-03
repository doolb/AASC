param([Parameter(Mandatory=$true)][string]$ClientPath,[Parameter(Mandatory=$true)][string]$ReportPath,[string]$Expected720="1280×720",[string]$Expected540="960×540")
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$preferences=Join-Path $env:LOCALAPPDATA 'AASC/VDClient/device.json'
$oldPreferences=if(Test-Path $preferences){[IO.File]::ReadAllBytes($preferences)}else{$null}
$process=$null;$previous=$null;$nativeBefore=$null;$report=@{passed=$false;checks=@()}
# 在已登录桌面运行 UIAutomation；回环认证不读取或记录用户令牌。
function Find([string]$id){
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
 $element=$script:window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
 if(-not $element){throw "Missing control: $id"};return $element
}
function Click([string]$id){$element=Find $id;$pattern=$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke()}
function NamedClick([string]$name){$c=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$name);$script:window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$c).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()}
function Value([string]$id,[string]$text){$element=Find $id;$pattern=$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);$pattern.SetValue($text)}
function Choose([string]$id,[string]$text){
 $element=Find $id;$element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$text)
 $until=[DateTime]::UtcNow.AddSeconds(5);do{$item=$element.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition);if($item){break};Start-Sleep -Milliseconds 100}while([DateTime]::UtcNow -lt $until)
 if(-not $item){throw "Missing choice $id/$text"};$item.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
}
function Selected([string]$id){return (Find $id).GetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern).Current.GetSelection()[0].Current.Name}
function RestoreOptions(){
 if(-not $script:previous){return}
 Choose 'EncodingSource' $script:previous.source;Choose 'EncodingResolution' $script:previous.resolution;Choose 'EncodingBandwidth' $script:previous.bandwidth
 if($script:previous.resolution -eq 'custom'){Value 'EncodingWidth' $script:previous.width;Value 'EncodingHeight' $script:previous.height}
 Click 'SaveEncoding';Saved;$script:previous=$null
}
function Saved(){
 Start-Sleep -Milliseconds 250
 $until=[DateTime]::UtcNow.AddSeconds(30)
 while(-not (Find 'SaveEncoding').Current.IsEnabled -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 100}
 $null=WaitText 'EncodingNotice' '已保存'
}
function WaitText([string]$id,[string]$pattern){
 $until=[DateTime]::UtcNow.AddSeconds(65)
 do{$text=(Find $id).Current.Name;if($text -match $pattern){return $text};Start-Sleep -Milliseconds 200}while([DateTime]::UtcNow -lt $until)
 throw "Text deadline $id : $text"
}
try{
 $process=Start-Process -FilePath $ClientPath -ArgumentList '--native' -PassThru
 $until=[DateTime]::UtcNow.AddSeconds(25)
 do{Start-Sleep -Milliseconds 300;$process.Refresh()}while($process.MainWindowHandle -eq 0 -and [DateTime]::UtcNow -lt $until)
 $script:window=[System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
 try{$mode=Find 'connectionMode'}catch{$mode=$null};if($mode){Choose 'connectionMode' '插件连接'};Value 'address' '127.0.0.1';Value 'port' '38960';Click 'connect'
 $until=[DateTime]::UtcNow.AddSeconds(20)
 do{try{$entry=Find 'toggleTools';if(-not $entry.Current.IsOffscreen){break}}catch{};Start-Sleep -Milliseconds 200}while([DateTime]::UtcNow -lt $until)
 Click 'toggleTools'
 # 回环测试不得把测试机自身鼠标送回自身；媒体验收与原厂输入服务检查分开。
 NamedClick '键盘 / 鼠标';$toggle=(Find 'inputToggle').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);if($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On){$toggle.Toggle()};NamedClick '画面 / 声音'
 $until=[DateTime]::UtcNow.AddSeconds(15);while(-not (Find 'SaveEncoding').Current.IsEnabled -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
 $previous=@{source=(Selected 'EncodingSource');resolution=(Selected 'EncodingResolution');bandwidth=(Selected 'EncodingBandwidth');width="1280";height="720"}
 if($previous.resolution -eq 'custom'){$previous.width=(Find 'EncodingWidth').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value;$previous.height=(Find 'EncodingHeight').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value}
 # 新宿主下验证原协议开关独立保存，最终还原用户原值。
 try{$native=Find 'NativeCompute'}catch{$native=$null}
 if($native -and $native.Current.IsEnabled){
  $toggle=$native.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);$nativeBefore=$toggle.Current.ToggleState
  $toggle.Toggle();NamedClick '保存原协议编码器开关';$null=WaitText 'EncodingNotice' '原协议编码器开关已保存'
  if($toggle.Current.ToggleState -eq $nativeBefore){throw 'Native encoder state did not change'}
  $toggle.Toggle();NamedClick '保存原协议编码器开关';$null=WaitText 'EncodingNotice' '原协议编码器开关已保存';$nativeBefore=$null
  $report.checks+='native-encoder-authoritative-toggle'
 }
 Choose 'EncodingSource' 'compute';Choose 'EncodingResolution' 'custom';Value 'EncodingWidth' '1023';Value 'EncodingHeight' '768';Click 'SaveEncoding'
 $null=WaitText 'EncodingNotice' '偶数';$report.checks+='invalid-custom-rejected'
 Choose 'EncodingResolution' '720p';Click 'SaveEncoding';Saved;$report.checks+='authoritative-save'
 Choose 'TransportChoice' 'WebSocket＋fMP4';Click 'videoStart';$report.media=WaitText 'Metrics' ($Expected720+'.*FPS');$report.checks+='720p-playback'
 $null=WaitText 'TransportStatus' 'WebSocket';Choose 'TransportChoice' 'WebRTC'
 if((Find 'TransportStatus').Current.Name -notmatch 'WebSocket'){throw 'Selecting transport interrupted current media'}
 Click 'RestartEncoding';$null=WaitText 'TransportStatus' 'WebRTC';$report.rtc=WaitText 'Metrics' ('WebRTC.*'+$Expected720+'.*FPS');$report.checks+='real-webrtc-switch'
 Choose 'TransportChoice' 'WebSocket＋fMP4';Click 'RestartEncoding';$null=WaitText 'TransportStatus' 'WebSocket';$report.fmp4Return=WaitText 'Metrics' ('WebSocket.*'+$Expected720+'.*FPS');$report.checks+='real-fmp4-switch-back'
 Choose 'EncodingResolution' '540p';Click 'SaveEncoding';Saved
 if((Find 'Metrics').Current.Name -notmatch $Expected720){throw 'Saving configuration interrupted current video'}
 Click 'RestartEncoding';$report.restarted=WaitText 'Metrics' ($Expected540+'.*FPS');$report.checks+='explicit-restart-540p'
 Click 'VideoStopButton';Choose 'EncodingResolution' '720p';Click 'SaveEncoding';Saved
 RestoreOptions
 Click 'disconnect';$report.checks+='stop-and-disconnect';$report.passed=$true
}catch{$report.error=$_.Exception.ToString();foreach($id in @('status','EncodingNotice','TransportStatus')){try{$report[$id]=(Find $id).Current.Name}catch{}};try{Click 'toolDevice';$report.logs=@((Find 'ConnectionLog').FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object {$_.Current.Name});$c=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,'画面 / 声音');$script:window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$c).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()}catch{}}
finally{
 try{if($null -ne $nativeBefore){$toggle=(Find 'NativeCompute').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);if($toggle.Current.ToggleState -ne $nativeBefore){$toggle.Toggle();NamedClick '保存原协议编码器开关';$null=WaitText 'EncodingNotice' '已保存'}}}catch{$report.nativeRestoreError=$_.Exception.Message;$report.passed=$false}
 try{if($previous){RestoreOptions}}catch{$report.restoreError=$_.Exception.Message;$report.passed=$false}
 if($process -and -not $process.HasExited){$null=$process.CloseMainWindow();if(-not $process.WaitForExit(5000)){$process.Kill()}}
 if($null -ne $oldPreferences){[IO.File]::WriteAllBytes($preferences,$oldPreferences)}elseif(Test-Path $preferences){Remove-Item -LiteralPath $preferences}
 $report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if(-not $report.passed){exit 1}
