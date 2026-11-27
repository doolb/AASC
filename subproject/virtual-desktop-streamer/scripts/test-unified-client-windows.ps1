param([Parameter(Mandatory=$true)][string]$ClientPath,[Parameter(Mandatory=$true)][string]$TokenPath,[Parameter(Mandatory=$true)][string]$ReportPath)
# 只操作指定新客户端窗口；令牌仅注入原生密码控件，不写入报告。
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$ClientPath;$start.WorkingDirectory=Split-Path $ClientPath -Parent;$start.UseShellExecute=$false
$app=[Diagnostics.Process]::Start($start);$report=[ordered]@{passed=$false;nativeControls=$true};$root=$null
function Find-Id($id){$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id))}
function Find-Name($name){$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name))}
function Invoke-Name($name){$element=Find-Name $name;if(-not $element){throw ('Missing native control: '+$name)};$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()}
function Wait-Check([scriptblock]$check,[string]$error,[int]$count=150){for($n=0;$n -lt $count;$n++){if(& $check){return};Start-Sleep -Milliseconds 100};throw $error}
try{
 Wait-Check {$app.Refresh();if($app.HasExited){throw ('Client exited: '+$app.ExitCode)};if($app.MainWindowHandle -eq 0){return $false};$script:root=[System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle);return ($null -ne (Find-Id 'connect'))} 'Native home not ready'
 $password=Find-Id 'token';if(-not $password.Current.IsPassword){throw 'Expected native password control'}
 $credential=[IO.File]::ReadAllText($TokenPath);$password.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($credential);$credential=$null
 (Find-Id 'connect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Wait-Check {return ($null -ne (Find-Id 'toggleTools')) -and -not (Find-Id 'toggleTools').Current.IsOffscreen} 'Session entry missing'
 (Find-Id 'toggleTools').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Wait-Check {(Find-Id 'disconnect').Current.IsEnabled} 'Native plugin authentication failed';$report.authenticated=$true
 (Find-Id 'toolDevice').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke();Invoke-Name '查看宿主性能'
 Wait-Check {return (@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|Where-Object{$_.Current.Name -like 'CPU *'}).Count -gt 0)} 'Host telemetry missing';$report.telemetry=$true
 Invoke-Name '画面 / 声音';Invoke-Name '获取宿主截图'
 Wait-Check {return (@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|Where-Object{$_.Current.Name -match '^宿主截图 [0-9]+×[0-9]+'}).Count -gt 0)} 'Host snapshot missing' 400;$report.snapshot=$true
 Wait-Check {(Find-Id 'videoStart').Current.IsEnabled} 'Snapshot media lease was not released' 200
 (Find-Id 'videoStart').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 $script:metrics=$null
 Wait-Check {foreach($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)){if($element.Current.Name -match '[0-9]+×[0-9]+.*[1-9][0-9]*[.,][0-9] FPS'){$script:metrics=$element.Current.Name;return $true}};return $false} 'Native video frames missing' 450
 $report.metrics=$metrics;Invoke-Name '键盘 / 鼠标';Invoke-Name '释放输入';Invoke-Name '手柄';Invoke-Name '画面 / 声音';Invoke-Name '收起';Invoke-Name '控制中心';Invoke-Name '停止视频'
 Wait-Check {(Find-Id 'videoStart').Current.IsEnabled} 'Stopped video did not release media' 200
 if(-not (Find-Id 'disconnect').Current.IsEnabled){throw 'Stopping video closed control session'};$report.controlSessionPreserved=$true
 $children=@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$app.Id)|Select-Object Name)
 if($children|Where-Object{$_.Name -match 'msedgewebview2|ffmpeg|Client.Core|WerFault'}){throw 'Native UI started a forbidden child process'}
 $report.children=$children;$report.passed=$true
 (Find-Id 'disconnect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}catch{$report.error=$_.Exception.ToString();if($root){$texts=@();foreach($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)){if($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text){$texts+=$element.Current.Name}};$report.texts=$texts}}
finally{$credential=$null;$app.Refresh();if(-not $app.HasExited){[void]$app.CloseMainWindow();if(-not $app.WaitForExit(8000)){$app.Kill()}};$report.exitCode=$app.ExitCode;$report.checkedUtc=[DateTime]::UtcNow.ToString('o');$report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8}
if(-not $report.passed){throw 'Native UI validation failed; see report'}
