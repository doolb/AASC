param([Parameter(Mandatory=$true)][string]$ClientPath,[Parameter(Mandatory=$true)][string]$ReportPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$preferences=Join-Path $env:LOCALAPPDATA 'AASC/VDClient/device.json'
$oldPreferences=if(Test-Path $preferences){[IO.File]::ReadAllBytes($preferences)}else{$null}
$process=$null;$previous=$null;$report=@{passed=$false;checks=@()}
# 在已登录桌面运行 UIAutomation；回环认证不读取或记录用户令牌。
function Find([string]$id){
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
 $element=$script:window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
 if(-not $element){throw "Missing control: $id"};return $element
}
function Click([string]$id){$element=Find $id;$pattern=$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke()}
function Value([string]$id,[string]$text){$element=Find $id;$pattern=$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);$pattern.SetValue($text)}
function Choose([string]$id,[string]$text){
 $element=Find $id;$element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand();Start-Sleep -Milliseconds 100
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$text)
 $item=$element.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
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
 $until=[DateTime]::UtcNow.AddSeconds(45)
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
 $until=[DateTime]::UtcNow.AddSeconds(15);while(-not (Find 'SaveEncoding').Current.IsEnabled -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
 $previous=@{source=(Selected 'EncodingSource');resolution=(Selected 'EncodingResolution');bandwidth=(Selected 'EncodingBandwidth');width="1280";height="720"}
 if($previous.resolution -eq 'custom'){$previous.width=(Find 'EncodingWidth').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value;$previous.height=(Find 'EncodingHeight').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value}
 Choose 'EncodingSource' 'compute';Choose 'EncodingResolution' 'custom';Value 'EncodingWidth' '1023';Value 'EncodingHeight' '768';Click 'SaveEncoding'
 $null=WaitText 'EncodingNotice' '偶数';$report.checks+='invalid-custom-rejected'
 Choose 'EncodingResolution' '720p';Click 'SaveEncoding';Saved;$report.checks+='authoritative-save'
 Click 'videoStart';$report.media=WaitText 'Metrics' '1280×720.*FPS';$report.checks+='720p-playback'
 Choose 'EncodingResolution' '540p';Click 'SaveEncoding';Saved
 if((Find 'Metrics').Current.Name -notmatch '1280×720'){throw 'Saving configuration interrupted current video'}
 Click 'RestartEncoding';$report.restarted=WaitText 'Metrics' '960×540.*FPS';$report.checks+='explicit-restart-540p'
 Click 'VideoStopButton';Choose 'EncodingResolution' '720p';Click 'SaveEncoding';Saved
 RestoreOptions
 Click 'disconnect';$report.checks+='stop-and-disconnect';$report.passed=$true
}catch{$report.error=$_.Exception.ToString()}
finally{
 try{if($previous){RestoreOptions}}catch{$report.restoreError=$_.Exception.Message;$report.passed=$false}
 if($process -and -not $process.HasExited){$null=$process.CloseMainWindow();if(-not $process.WaitForExit(5000)){$process.Kill()}}
 if($null -ne $oldPreferences){[IO.File]::WriteAllBytes($preferences,$oldPreferences)}elseif(Test-Path $preferences){Remove-Item -LiteralPath $preferences}
 $report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if(-not $report.passed){exit 1}
