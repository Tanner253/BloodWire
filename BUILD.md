# Build the Blood core

The browser and server both load `web/wirecore.wasm`. You only need a compiler to rebuild it. Run these commands from the repository root with Node 22.14 or newer.

```sh
npm ci
npm run build
npm test
```

The build runs `blood check`, `blood lint`, and `blood test --engine vm` in `wirecore/`, then builds the shared WebAssembly module. For native Blood tests, run `node tools/build.mjs --test`. That performs the same build with `--engine native`. The separate `npm test` command runs the Node tests.

## Compiler

Use [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28), Clang 16+ and `wasm-ld`. Set `BLOOD`, `BLOOD_CC`, and `BLOOD_WASM_LD` to absolute executable paths to override discovery. Otherwise the script prefers `.toolchain/bin/blood` (or `blood.exe`) and falls back to `blood` on PATH. Windows also checks Unity Hub's WebGL LLVM tools. Native Windows tests require `lld-link.exe`, MSVC x64 libraries and the Windows SDK. See [Blood on Windows](https://github.com/anomalyco/blood/blob/v0.0.28/docs/windows-bootstrap.md).

## Reproduce the Windows x64 setup

This checkout was tested with Unity 6000.6.4f1 WebGL's Clang 22 and Visual Studio Community 18's MSVC 14.51.36231. For a fresh checkout on the same setup, use PowerShell 7. These steps only write to the ignored `.toolchain` folder.

```powershell
$tools = New-Item -ItemType Directory -Path .toolchain -Force
$release = 'https://github.com/anomalyco/blood/releases/download/v0.0.28'
$zip = Join-Path $tools 'blood-0.0.28-windows-x86_64.zip'
Invoke-WebRequest "$release/blood-0.0.28-windows-x86_64.zip" -OutFile $zip
if ((Get-FileHash $zip).Hash -ne '096AB95093B94792736121437F43F5EED7A240D14030196C126DB79DD1F6AA0B') { throw 'Blood checksum mismatch' }
Expand-Archive -LiteralPath $zip -DestinationPath $tools -Force
npm run build
```

If Unity provides only the multi-driver `lld.exe` and the full Windows SDK is absent, set up the Windows driver and the five import libraries locally. Microsoft's [SDK package](https://www.nuget.org/packages/Microsoft.Windows.SDK.CPP.x64/10.0.26100.9457) supplies the libraries. The build script locates MSVC with Visual Studio's `vswhere`.

```powershell
$llvm = 'C:\Program Files\Unity\Hub\Editor\6000.6.4f1\Editor\Data\PlaybackEngines\WebGLSupport\BuildTools\Emscripten\llvm'
Copy-Item -LiteralPath "$llvm\lld.exe" -Destination .toolchain\bin\lld-link.exe
$id = 'microsoft.windows.sdk.cpp.x64'
$ver = '10.0.26100.9457'
$pkg = "$PWD\.toolchain\$id.$ver.nupkg"
Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$id/$ver/$id.$ver.nupkg" -OutFile $pkg
if ((Get-FileHash $pkg).Hash -ne '52BD17C63D3B6D268F385C358F34D0EB595B9C1DEB3273855ABD2EC5C095D132') { throw 'SDK checksum mismatch' }
$sdk = New-Item -ItemType Directory -Path .toolchain\winsdk -Force
$archive = [IO.Compression.ZipFile]::OpenRead($pkg)
try {
  foreach ($entry in $archive.Entries) {
    if ($entry.FullName -match '^c/(um|ucrt)/x64/(ws2_32|kernel32|synchronization|bcrypt|ucrt)\.lib$') {
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $sdk $entry.Name), $true)
    }
  }
} finally { $archive.Dispose() }
node tools/build.mjs --test
```
