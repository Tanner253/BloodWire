param(
  [string]$UnityData = 'C:\Program Files\Unity\Hub\Editor\6000.6.4f1\Editor\Data',
  [string]$OutputDir = (Join-Path $PSScriptRoot '..\..\..\.cache\unity-smoke')
)
$ErrorActionPreference = 'Stop'
$out = (New-Item -Force -ItemType Directory -Path $OutputDir).FullName
$pkg = Split-Path $PSScriptRoot
$mono = "$UnityData\MonoBleedingEdge\bin\mono.exe"
$lib = "$UnityData\MonoBleedingEdge\lib\mono\4.5"
$refs = "$UnityData\Managed\UnityEngine"
$json = "$refs\Newtonsoft.Json.dll"
$common = @('/nologo', '/langversion:8', "/r:$json", "/r:$lib\Facades\netstandard.dll")
Copy-Item -LiteralPath $json -Destination "$out\Newtonsoft.Json.dll" -Force
& $mono "$lib\csc.exe" @common /target:library "/out:$out\BloodWire.Client.dll" "$pkg\Runtime\WireClient.cs"
if ($LASTEXITCODE) { throw 'Client compile failed' }
$unity = @('Core', 'IMGUI', 'ImageConversion', 'ScreenCapture', 'TextRendering', 'InputLegacy') |
  ForEach-Object { "/r:$refs\UnityEngine.$($_)Module.dll" }
& $mono "$lib\csc.exe" @common @unity /target:library "/r:$lib\System.Net.Http.dll" "/r:$out\BloodWire.Client.dll" "/out:$out\Arena.dll" "$pkg\Samples~\Arena\BloodWireArena.cs" "$pkg\Samples~\Arena\ArenaPin.cs"
if ($LASTEXITCODE) { throw 'Sample compile failed' }
& $mono "$lib\csc.exe" @common /target:exe "/out:$out\Smoke.exe" "/r:$out\BloodWire.Client.dll" "$PSScriptRoot\Smoke.cs"
if ($LASTEXITCODE) { throw 'Harness compile failed' }
Write-Output "Compiled the client, sample and harness in $out"
