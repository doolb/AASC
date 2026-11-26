param(
 [Parameter(Mandatory=$true)][string]$ClientPath,
 [Parameter(Mandatory=$true)][string]$TokenPath,
 [Parameter(Mandatory=$true)][string]$ReportPath
)
# 只操作指定客户端窗口；令牌仅用于密码输入，不进入日志或报告。
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$expected=[IO.Path]::GetFullPath($ClientPath)
$client=@(Get-Process -Name Client.Wpf|Where-Object{$_.Path -eq $expected})[0]
$root=[System.Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsPasswordProperty,$true)
$input=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
if(-not $input){throw 'Password input is missing in shared page'}
$credential=[IO.File]::ReadAllText($TokenPath).Trim()
$pattern=$input.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$pattern.SetValue($credential);$credential=$null
function Find-Name($name){$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name))}
$connect=Find-Name '连接';if(-not $connect){throw 'Connect button not found'}
$connect.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
$connected=$false
for($n=0;$n -lt 100;$n++){
 $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
 foreach($element in $all){if($element.Current.Name -like '已认证连接*'){$connected=$true;break}}
 if($connected){break};Start-Sleep -Milliseconds 100
}
if(-not $connected){throw 'Shared Windows page did not authenticate'}
(Find-Name '断开').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
@{passed=$true;authenticated=$true;uiAutomation=$true;title=$client.MainWindowTitle;checkedUtc=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content $ReportPath -Encoding UTF8
