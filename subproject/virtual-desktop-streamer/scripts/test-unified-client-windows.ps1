param([Parameter(Mandatory=$true)][string]$ClientPath,[Parameter(Mandatory=$true)][string]$TokenPath,[Parameter(Mandatory=$true)][string]$ReportPath,[string]$Address="192.168.1.101",[int]$Port=38960,[switch]$InputProbe)
# 只操作指定新客户端窗口；令牌仅注入原生密码控件，不写入报告。
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$ClientPath;$start.WorkingDirectory=Split-Path $ClientPath -Parent;$start.UseShellExecute=$false
$app=[Diagnostics.Process]::Start($start);$report=[ordered]@{passed=$false;nativeControls=$true};$root=$null
function Find-Id($id){$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id))}
function Find-Name($name){$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name))}
function Invoke-Name($name){$element=Find-Name $name;if(-not $element){throw ('Missing native control: '+$name)};$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()}
function Card-Visible {$card=Find-Id 'openWorkspace';return ($null -ne $card -and -not $card.Current.IsOffscreen)}
function Wait-Check([scriptblock]$check,[string]$error,[int]$count=150){for($n=0;$n -lt $count;$n++){if(& $check){return};Start-Sleep -Milliseconds 100};throw $error}
try{
 Wait-Check {$app.Refresh();if($app.HasExited){throw ('Client exited: '+$app.ExitCode)};if($app.MainWindowHandle -eq 0){return $false};$script:root=[System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle);return ($null -ne (Find-Id 'connect'))} 'Native home not ready'
 if(Card-Visible){throw 'Disconnected device card must be hidden'};$report.cardInitiallyHidden=$true
 (Find-Id 'address').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Address)
 (Find-Id 'port').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue([string]$Port)
 $password=Find-Id 'token';if(-not $password.Current.IsPassword){throw 'Expected native password control'}
 # 无效认证不得提前显示设备卡片；完成清理后再测试有效连接。
 $password.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('invalid-probe-'+[guid]::NewGuid().ToString('N'))
 (Find-Id 'connect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Start-Sleep -Milliseconds 300
 Wait-Check {(Find-Id 'connect').Current.IsEnabled} 'Invalid authentication did not finish'
 if(Card-Visible){throw 'Failed authentication exposed device card'};$report.cardFailureHidden=$true
 $credential=[IO.File]::ReadAllText($TokenPath);$password.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($credential);$credential=$null
 (Find-Id 'connect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Wait-Check {return ($null -ne (Find-Id 'toggleTools')) -and -not (Find-Id 'toggleTools').Current.IsOffscreen} 'Session entry missing'
 (Find-Id 'toggleTools').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Wait-Check {(Find-Id 'disconnect').Current.IsEnabled} 'Native plugin authentication failed';$report.authenticated=$true
 Invoke-Name '返回设备'
 if(-not (Card-Visible)){throw 'Authenticated device card is missing'};$report.cardConnectedVisible=$true
 (Find-Id 'openWorkspace').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 (Find-Id 'toggleTools').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 if(-not $InputProbe){
  # 客户端与宿主同机时，真实鼠标回注会再次进入画面窗口；媒体回归关闭转发，输入另在隔离模式验证。
  Invoke-Name '键盘 / 鼠标';$inputSwitch=(Find-Id 'inputToggle').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if($inputSwitch.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On){$inputSwitch.Toggle()}
 }

 (Find-Id 'toolDevice').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke();Invoke-Name '查看宿主性能'
 Wait-Check {return (@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|Where-Object{$_.Current.Name -like 'CPU *'}).Count -gt 0)} 'Host telemetry missing';$report.telemetry=$true
 Invoke-Name '画面 / 声音';Invoke-Name '获取宿主截图'
 Wait-Check {return (@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|Where-Object{$_.Current.Name -match '^宿主截图 [0-9]+×[0-9]+'}).Count -gt 0)} 'Host snapshot missing' 400;$report.snapshot=$true
 Wait-Check {(Find-Id 'videoStart').Current.IsEnabled} 'Snapshot media lease was not released' 200
 (Find-Id 'videoStart').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 $script:metrics=$null
 Wait-Check {foreach($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)){if($element.Current.Name -match '[0-9]+×[0-9]+.*[1-9][0-9]*[.,][0-9] FPS'){$script:metrics=$element.Current.Name;return $true}};return $false} 'Native video frames missing' 450

 if($InputProbe){
  # 仅在隔离代理下执行，代理截获输入消息，避免同桌面捕获造成自反馈或业务点击。
  if($Port -ne 38961 -or $Address -ne '192.168.1.39'){throw 'Input probe requires isolated proxy'}
  Add-Type -Path (Join-Path $PSScriptRoot '..\..\virtual-desktop-client\scripts\native-input-probe.cs')
  Invoke-Name '收起';Start-Sleep -Milliseconds 300
  $video=[NativeInputProbe]::Find($app.MainWindowHandle)
  if($video -eq [IntPtr]::Zero){throw 'Native video HWND missing'}
  [NativeInputProbe]::SetForegroundWindow($app.MainWindowHandle)|Out-Null
  $rect=New-Object NativeInputProbe+Rect;[NativeInputProbe]::GetClientRect($video,[ref]$rect)|Out-Null
  $scale=[Math]::Min($rect.Right/1920.0,$rect.Bottom/1080.0);$width=[int][Math]::Floor(1920*$scale);$height=[int][Math]::Floor(1080*$scale)
  $x=[int][Math]::Floor(($rect.Right-$width)/2)+[int][Math]::Floor(($width-1)*0.25)
  $y=[int][Math]::Floor(($rect.Bottom-$height)/2)+[int][Math]::Floor(($height-1)*0.75)
  # 此处必须走真实命中与系统鼠标路由；旧版 STATIC 透明命中会在点击前失败。
  $report.systemPointerStart=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  [NativeInputProbe]::RealMove($app.MainWindowHandle,$video,$x,$y)
  [NativeInputProbe]::RealClick($app.MainWindowHandle,$video,$x,$y,2,4)
  [NativeInputProbe]::RealClick($app.MainWindowHandle,$video,$x,$y,2,4)
  [NativeInputProbe]::RealClick($app.MainWindowHandle,$video,$x,$y,8,16)
  [NativeInputProbe]::RealClick($app.MainWindowHandle,$video,$x,$y,32,64)
  $report.systemPointerEnd=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $report.systemPointerRouting=$true
  [NativeInputProbe]::Wheel($video,$x,$y,$false);[NativeInputProbe]::Wheel($video,$x,$y,$true)
  foreach($button in @(1,2)){[NativeInputProbe]::ExtraButton($video,0x20b,$x,$y,$button);[NativeInputProbe]::ExtraButton($video,0x20c,$x,$y,$button)}
  # Ctrl 按住期间点击，不应由正常捕获释放错误地释放键盘。
  [NativeInputProbe]::Key($video,0x100,17)
  [NativeInputProbe]::Mouse($video,0x201,$x,$y);[NativeInputProbe]::Mouse($video,0x202,$x,$y)
  [NativeInputProbe]::Key($video,0x101,17)
  # 拖出边界后仍要发送抬起，并将坐标钳制到边缘。
  [NativeInputProbe]::Mouse($video,0x201,$x,$y);[NativeInputProbe]::Mouse($video,0x200,-40,-40);[NativeInputProbe]::Mouse($video,0x202,-40,-40)
  [NativeInputProbe]::Key($video,0x100,17);[NativeInputProbe]::Key($video,0x100,27)
  [NativeInputProbe]::Mouse($video,0x201,$x,$y);[NativeInputProbe]::Mouse($video,0x202,$x,$y)
  Invoke-Name '控制中心';Invoke-Name '键盘 / 鼠标'
  $toggle=Find-Id 'inputToggle'
  if($toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw 'Ctrl+Esc did not disable input'}
  $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
  (Find-Name '相对模式').GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
  [NativeInputProbe]::SetForegroundWindow($app.MainWindowHandle)|Out-Null
  [NativeInputProbe]::GetClientRect($video,[ref]$rect)|Out-Null
  $cx=[int][Math]::Floor($rect.Right/2);$cy=[int][Math]::Floor($rect.Bottom/2)
  [NativeInputProbe]::Mouse($video,0x201,$cx,$cy);[NativeInputProbe]::Mouse($video,0x202,$cx,$cy)
  [NativeInputProbe]::Mouse($video,0x200,($cx+25),($cy+12))
  [NativeInputProbe]::Key($video,0x100,17);[NativeInputProbe]::Key($video,0x100,27)
  (Find-Name '绝对模式').GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
  $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
  Invoke-Name '设备';Invoke-Name '深色主题';Invoke-Name '亮色主题'
  $layoutProbes=@()
  function Check-LayoutPointer([string]$name){
   Start-Sleep -Milliseconds 250
   $r=New-Object NativeInputProbe+Rect;[NativeInputProbe]::GetClientRect($video,[ref]$r)|Out-Null
   $fit=[Math]::Min($r.Right/1920.0,$r.Bottom/1080.0);$w=[int][Math]::Floor(1920*$fit);$h=[int][Math]::Floor(1080*$fit)
   $targets=@{'drawer-open'=@(0.2,0.3);'tools-110-percent'=@(0.35,0.45);'fullscreen'=@(0.65,0.55);'restored'=@(0.8,0.7)}
   $target=$targets[$name]
   $px=[int][Math]::Floor(($r.Right-$w)/2)+[int][Math]::Floor(($w-1)*$target[0])
   $py=[int][Math]::Floor(($r.Bottom-$h)/2)+[int][Math]::Floor(($h-1)*$target[1])
   [NativeInputProbe]::SetForegroundWindow($app.MainWindowHandle)|Out-Null
   [NativeInputProbe]::RealMove($app.MainWindowHandle,$video,$px,$py)
   return @{layout=$name;width=$r.Right;height=$r.Bottom;x=$px;y=$py;expectedX=$target[0];expectedY=$target[1]}
  }
  $layoutProbes+=Check-LayoutPointer 'drawer-open'
  Invoke-Name '+';$layoutProbes+=Check-LayoutPointer 'tools-110-percent';Invoke-Name '−'
  Invoke-Name '全屏';$layoutProbes+=Check-LayoutPointer 'fullscreen';Invoke-Name '全屏'
  $layoutProbes+=Check-LayoutPointer 'restored'
  $report.pointerProbe=@{quarterX=$x;threeQuarterY=$y;layouts=$layoutProbes;doubleClick=$true;dragOutside=$true;releaseShortcut=$true}

 }
 $report.metrics=$metrics;Invoke-Name '键盘 / 鼠标';Invoke-Name '释放输入';Invoke-Name '手柄';Invoke-Name '画面 / 声音';Invoke-Name '收起';Invoke-Name '控制中心';Invoke-Name '停止视频'
 Wait-Check {(Find-Id 'videoStart').Current.IsEnabled} 'Stopped video did not release media' 200
 if(-not (Find-Id 'disconnect').Current.IsEnabled){throw 'Stopping video closed control session'};$report.controlSessionPreserved=$true
 $children=@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$app.Id)|Select-Object Name)
 if($children|Where-Object{$_.Name -match 'msedgewebview2|ffmpeg|Client.Core|WerFault'}){throw 'Native UI started a forbidden child process'}
 $report.children=$children
 (Find-Id 'disconnect').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
 Invoke-Name '返回设备'
 Wait-Check {(Find-Id 'connect').Current.IsEnabled} 'Disconnect did not complete'
 if(Card-Visible){throw 'Disconnected device card remained visible'};$report.cardDisconnectedHidden=$true
 $report.passed=$true
}catch{$report.error=$_.Exception.ToString();if($root){$texts=@();foreach($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)){if($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text){$texts+=$element.Current.Name}};$report.texts=$texts}}
finally{$credential=$null;$app.Refresh();if(-not $app.HasExited){[void]$app.CloseMainWindow();if(-not $app.WaitForExit(8000)){$app.Kill()}};$report.exitCode=$app.ExitCode;$report.checkedUtc=[DateTime]::UtcNow.ToString('o');$report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8}
if(-not $report.passed){throw 'Native UI validation failed; see report'}
