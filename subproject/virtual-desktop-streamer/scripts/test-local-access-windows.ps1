param(
    [string]$LanAddress='192.168.1.101',
    [int]$ManagementPort=38890,
    [int]$MediaPort=38960,
    [string]$PluginHome=(Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'),
    [Parameter(Mandatory=$true)][string]$ReportPath
)
$ErrorActionPreference='Stop'
$report=[ordered]@{passed=$false;checks=@();checkedUtc=[DateTime]::UtcNow.ToString('o')}
$token=$null
# 报告只包含断言名称；不写响应正文、请求头或令牌。
function Check($value,[string]$name){if(-not $value){throw $name};$report.checks+= $name}
function Request([string]$address,[string]$method='GET',$headers=@{}) {
    $request=[Net.HttpWebRequest]::Create($address)
    $request.Method=$method;$request.Timeout=10000;$request.Proxy=$null
    if($method -eq 'POST'){$request.ContentLength=0}
    foreach($name in $headers.Keys){$request.Headers[$name]=$headers[$name]}
    try {$response=$request.GetResponse()}
    catch [Net.WebException] {if(-not $_.Exception.Response){throw};$response=$_.Exception.Response}
    try {
        $reader=[IO.StreamReader]::new($response.GetResponseStream())
        try {$body=$reader.ReadToEnd()}finally{$reader.Dispose()}
        return @{status=[int]$response.StatusCode;body=$body;cache=$response.Headers['Cache-Control']}
    } finally {$response.Dispose()}
}
function Session([string]$address,[string]$credential,[string]$origin='') {
    $socket=[Net.WebSockets.ClientWebSocket]::new()
    $deadline=[Threading.CancellationTokenSource]::new(10000)
    try {
        if($origin){$socket.Options.SetRequestHeader('Origin',$origin)}
        $socket.ConnectAsync([Uri]$address,$deadline.Token).GetAwaiter().GetResult()
        $bytes=[Text.Encoding]::UTF8.GetBytes((@{type='session.authenticate';protocol=2;token=$credential}|ConvertTo-Json -Compress))
        $socket.SendAsync([ArraySegment[byte]]::new($bytes),[Net.WebSockets.WebSocketMessageType]::Text,$true,$deadline.Token).GetAwaiter().GetResult()
        $buffer=New-Object byte[] 4096
        $frame=$socket.ReceiveAsync([ArraySegment[byte]]::new($buffer),$deadline.Token).GetAwaiter().GetResult()
        return ([Text.Encoding]::UTF8.GetString($buffer,0,$frame.Count)|ConvertFrom-Json).type
    } finally {$socket.Abort();$socket.Dispose();$deadline.Dispose()}
}
try {
    $token=[IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt'))
    $local='http://127.0.0.1:'+$ManagementPort+'/'
    $lan='http://'+$LanAddress+':'+$ManagementPort+'/'
    Check ((Request ($local+'plugins')).status -eq 200) 'local-management-no-token'
    $reply=Request ($local+'local-token') 'POST'
    Check ($reply.status -eq 200 -and $reply.cache -eq 'no-store' -and ($reply.body|ConvertFrom-Json).token -ceq $token) 'local-token-matches-private-file-no-store'
    $reply=$null
    Check ((Request ($local+'local-token')).status -eq 405) 'token-get-rejected'
    Check ((Request ($local+'plugins') 'GET' @{Origin='http://outside.example';'X-Forwarded-For'='127.0.0.1'}).status -eq 401) 'untrusted-origin-forwarded-header-rejected'
    Check ((Request ($local+'local-token') 'POST' @{Origin='http://outside.example'}).status -eq 403) 'untrusted-origin-token-rejected'
    Check ((Request ($lan+'plugins')).status -eq 401) 'lan-empty-token-rejected'
    Check ((Request ($lan+'plugins') 'GET' @{Authorization='Bearer wrong-token-000000000000000000000000'}).status -eq 401) 'lan-wrong-token-rejected'
    Check ((Request ($lan+'plugins') 'GET' @{Authorization=('AascToken '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($token)))}).status -eq 200) 'lan-valid-token-accepted'
    Check ((Request ($lan+'local-token') 'POST' @{Authorization=('AascToken '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($token)))}).status -eq 403) 'lan-token-read-forbidden-even-authenticated'
    $ws='ws://127.0.0.1:'+$MediaPort+'/session'
    Check ((Session $ws '') -eq 'session.ready') 'local-tool-media-no-token'
    Check ((Session $ws '' ('http://127.0.0.1:'+$MediaPort)) -eq 'session.ready') 'local-media-page-no-token'
    Check ((Session $ws '' ('http://127.0.0.1:'+$ManagementPort)) -eq 'session.ready') 'local-management-page-media-no-token'
    Check ((Session $ws '' 'http://outside.example') -eq 'session.error') 'untrusted-websocket-origin-rejected'
    $ws='ws://'+$LanAddress+':'+$MediaPort+'/session'
    Check ((Session $ws '') -eq 'session.error') 'lan-media-empty-token-rejected'
    Check ((Session $ws $token) -eq 'session.ready') 'lan-media-valid-token-accepted'
    $report.passed=$true
} catch {$report.error=$_.Exception.Message;throw}
finally {$token=$null;$report|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $ReportPath -Encoding UTF8}
