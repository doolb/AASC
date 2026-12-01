param([Parameter(Mandatory=$true)][string]$AssemblyPath,[Parameter(Mandatory=$true)][string]$PluginRoot,[Parameter(Mandatory=$true)][string]$HostDirectory,[Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$report=@{passed=$false;scope='shared-texture-and-vendor-adapter-contract';nativeTransportValidated=$false}
$registration=$null;$provider=$null;$proxy=$null
try {
 [void][Reflection.Assembly]::LoadFrom((Join-Path $HostDirectory 'Aasc.Streamer.Plugin.Sdk.dll'))
 [void][Reflection.Assembly]::LoadFrom((Join-Path $HostDirectory 'Aasc.Streamer.Plugin.Host.dll'))
 [void][Reflection.Assembly]::LoadFrom((Join-Path $PluginRoot 'Aasc.Streamer.Plugin.GpuEncoder.dll'))
 $vendor=[Reflection.Assembly]::LoadFrom($AssemblyPath)
 $provider=New-Object Aasc.Streamer.Plugin.GpuEncoder.GpuEncoderPlugin
 $context=New-Object Aasc.Streamer.Plugin.Sdk.PluginContext
 $context.PackageDirectory=$PluginRoot;$provider.Start($context)
 $registration=[Aasc.Streamer.Plugin.Host.HostVideoEncoders]::Register($provider)
 # 构造只用于适配契约的原厂基类状态；不伪造网络连接，不把本测试称作原厂串流成功。
 $original=[Runtime.Serialization.FormatterServices]::GetUninitializedObject($vendor.ManifestModule.ResolveType(0x02003E1B))
 $size=[SharpDX.Size2]::new(1280,720)
 $vendor.ManifestModule.ResolveField(0x04014D91).SetValue($original,$size)
 $proxy=[Aasc.Streamer.Plugin.Host.NativeEncoderBridge]::Wrap($original)
 if($proxy.GetType().FullName -ne 'Aasc.Streamer.PluginEncoderV1'){throw 'adapter not selected'}
 $factory=New-Object SharpDX.DXGI.Factory1
 $adapter=$factory.GetAdapter1(0)
 $device=[SharpDX.Direct3D11.Device]::new($adapter,[SharpDX.Direct3D11.DeviceCreationFlags]::BgraSupport)
 $newGraphics=[SharpDX.Toolkit.Graphics.GraphicsDevice].GetMethods() | Where-Object {$_.Name -ceq 'New' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType -eq [SharpDX.Direct3D11.Device]}
 $graphics=$newGraphics.Invoke($null,@($device))
 $init=$vendor.ManifestModule.ResolveMethod(0x0602153E)
 $parameters=$init.GetParameters()
 $arguments=@($adapter,$graphics,[Enum]::ToObject($parameters[2].ParameterType,1),[Enum]::ToObject($parameters[3].ParameterType,0),[Enum]::ToObject($parameters[4].ParameterType,0),[Enum]::ToObject($parameters[5].ParameterType,0))
 [void]$init.Invoke($proxy,$arguments)
 $table=[Aasc.Streamer.Plugin.Host.NativeEncoderBridge].GetField('States',[Reflection.BindingFlags]'Static,NonPublic').GetValue($null)
 $stateArgs=@($proxy,$null)
 if(-not $table.GetType().GetMethod('TryGetValue').Invoke($table,$stateArgs)){throw 'missing bridge state'}
 $state=$stateArgs[1]
 $session=$state.GetType().GetField('Session').GetValue($state)
 if($null -eq $session){throw 'plugin initialization fell back'}
 $target=$vendor.ManifestModule.ResolveMethod(0x06021534).Invoke($proxy,@())
 $device.ImmediateContext.ClearRenderTargetView($target,[SharpDX.Mathematics.Color4]::new(0.2,0.4,0.8,1.0))
 $device.ImmediateContext.Flush()
 $private=[Reflection.BindingFlags]'Instance,NonPublic'
 $mutex=$state.GetType().GetField('mutex',$private).GetValue($state)
 $mutex.Release([long]0)
 $state.GetType().GetField('locked',$private).SetValue($state,$false)
 $input=New-Object Aasc.Streamer.Plugin.Sdk.VideoEncoderInput
 $input.SharedTextureHandle=$state.GetType().GetField('sharedHandle',$private).GetValue($state)
 $input.Timestamp=123456;$input.ForceKeyFrame=$true
 $packet=$session.Encode($input)
 if($packet.Timestamp -ne 123456 -or -not $packet.KeyFrame -or $packet.AnnexB.Length -lt 100){throw 'invalid packet contract'}
 [IO.File]::WriteAllBytes((Join-Path $OutputDirectory 'bridge.h264'),$packet.AnnexB)
 [void]$mutex.Acquire([long]0,5000)
 $state.GetType().GetField('locked',$private).SetValue($state,$true)
 $submit=$vendor.ManifestModule.ResolveMethod(0x06021540)
 $metadata=[Activator]::CreateInstance($submit.GetParameters()[0].ParameterType.GetElementType())
 $before=[Aasc.Streamer.Plugin.Host.NativeEncoderBridge]::EncodedFrames
 try {[void]$submit.Invoke($proxy,@($metadata,$true));throw 'missing connection must fail'}catch {
   if([Aasc.Streamer.Plugin.Host.NativeEncoderBridge]::EncodedFrames -ne $before+1){throw}
 }
 $report.passed=$true;$report.bytes=$packet.AnnexB.Length;$report.encodeMs=$packet.EncodeMilliseconds
 $report.adapterForwardingValidated=$true
} catch { $report.error=$_.Exception.ToString();$report.scriptStack=$_.ScriptStackTrace }
finally {
 if($proxy -is [IDisposable]){try{[void]$vendor.ManifestModule.ResolveMethod(0x0602154C).Invoke($proxy,@())}catch{$report.disposeError=$_.Exception.ToString();$report.passed=$false}}
 if($registration){$registration.Dispose()}
 if($provider){$provider.Stop()}
 $report | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $OutputDirectory 'bridge-report.json') -Encoding UTF8
}
if(-not $report.passed){throw $report.error}
