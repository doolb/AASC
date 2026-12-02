param([Parameter(Mandatory=$true)][string]$ClientPath,[Parameter(Mandatory=$true)][string]$ReportPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$preferences=Join-Path $env:LOCALAPPDATA 'AASC/VDClient/device.json'
$old=if(Test-Path $preferences){[IO.File]::ReadAllBytes($preferences)}else{$null}
$process=$null;$report=@{passed=$false}
function Find([string]$id){
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
 $element=$script:window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
 if(-not $element){throw "Missing control: $id"};return $element
}
function Value([string]$id,[string]$value){(Find $id).GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($value)}
try{
 $process=Start-Process -FilePath $ClientPath -ArgumentList '--native' -PassThru
 $until=[DateTime]::UtcNow.AddSeconds(20)
 do{Start-Sleep -Milliseconds 200;$process.Refresh()}while($process.MainWindowHandle -eq 0 -and [DateTime]::UtcNow -lt $until)
 $script:window=[System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
 $mode=Find 'connectionMode';$mode.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,'原协议直连')
 $mode.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition).GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
 # 只请求发现，使用不可能匹配的临时账户，不建立远端媒体会话或修改宿主配置。
 Value 'address' '192.168.1.61';Value 'account' ('aasc-negative-'+[Guid]::NewGuid().ToString('N'))
 (Find 'connect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 $until=[DateTime]::UtcNow.AddSeconds(15)
 do{$status=(Find 'status').Current.Name;if($status.StartsWith('连接失败：')){break};Start-Sleep -Milliseconds 200}while([DateTime]::UtcNow -lt $until)
 Start-Sleep -Seconds 2
 $report.status=(Find 'status').Current.Name
 if(-not $report.status.StartsWith('连接失败：')){throw '具体错误被清理流程覆盖'}
 if(-not (Find 'connect').Current.IsEnabled){throw '失败后未允许重试'}
 $report.passed=$true
}catch{$report.error=$_.Exception.ToString()}
finally{
 if($process -and -not $process.HasExited){$null=$process.CloseMainWindow();if(-not $process.WaitForExit(5000)){$process.Kill()}}
 if($null -ne $old){[IO.File]::WriteAllBytes($preferences,$old)}elseif(Test-Path $preferences){Remove-Item -LiteralPath $preferences}
 $report|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if(-not $report.passed){exit 1}
