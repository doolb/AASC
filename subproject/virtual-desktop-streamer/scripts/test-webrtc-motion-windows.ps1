# 在当前交互桌面显示有运动的测试图形，验收结束自动关闭，不更改显示器模式或输入设置。
param([Parameter(Mandatory=$true)][string]$ReportPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form=New-Object System.Windows.Forms.Form
$form.Text='AASC WebRTC 带宽验证（自动关闭）'
$form.Size=New-Object System.Drawing.Size(1200,720)
$form.StartPosition='CenterScreen';$form.TopMost=$true
$script:step=0
$form.Add_Paint({
    param($sender,$event)
    $event.Graphics.Clear([Drawing.Color]::FromArgb(20,30,50))
    for($row=0;$row -lt 7;$row++){
        for($column=0;$column -lt 12;$column++){
            $color=[Drawing.Color]::FromArgb((($column*23+$script:step*3)%256),(($row*31+$script:step*2)%256),(($column*11+$row*13+$script:step)%256))
            $brush=New-Object Drawing.SolidBrush($color)
            try{$event.Graphics.FillRectangle($brush,($column*100),($row*100),90,90)}finally{$brush.Dispose()}
        }
    }
})
$timer=New-Object Windows.Forms.Timer;$timer.Interval=33
$timer.Add_Tick({
    $script:step++;$form.Invalidate()
    if($script:step%30 -eq 0){@{visible=$form.Visible;frames=$script:step;width=$form.Width;height=$form.Height}|ConvertTo-Json|Set-Content -LiteralPath $ReportPath -Encoding UTF8}
})
$finish=New-Object Windows.Forms.Timer;$finish.Interval=120000;$finish.Add_Tick({$form.Close()})
try{$timer.Start();$finish.Start();[Windows.Forms.Application]::Run($form)}finally{$timer.Dispose();$finish.Dispose();$form.Dispose()}
