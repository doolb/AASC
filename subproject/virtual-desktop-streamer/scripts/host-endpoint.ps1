# 根据新旧配置生成可连接地址；通配监听的本机管理请求必须使用回环。
function Get-HostEndpoint($Config) {
    if ($null -ne $Config.'listen-address' -or $null -ne $Config.port) {
        if (-not $Config.'listen-address' -or $null -eq $Config.port -or $Config.port -lt 1 -or $Config.port -gt 65535) { throw 'Invalid listen-address/port' }
        $address = $Config.'listen-address'
        if ($address -eq '0.0.0.0') { $address = '127.0.0.1' }
        return ([UriBuilder]::new('http', $address, [int]$Config.port, '/')).Uri.AbsoluteUri
    }
    if ($Config.prefix) { return $Config.prefix }
    return 'http://127.0.0.1:38890/'
}
