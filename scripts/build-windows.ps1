$ErrorActionPreference = "Stop"
$target = "x86_64-pc-windows-msvc"

function Invoke-Checked([string] $program, [string[]] $arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$program failed ($LASTEXITCODE)"
    }
}

Push-Location (Join-Path $PSScriptRoot "..")
try {
    Invoke-Checked "rustup" @("target", "add", $target)
    Invoke-Checked "pnpm.cmd" @("install", "--frozen-lockfile")
    $buildArgs = @("tauri", "build", "--target", $target, "--bundles", "nsis")
    # 有签名私钥才叠上发版配置（产出应用内更新用的 -setup.nsis.zip 与 .sig）；没有就只出安装程序
    if ($env:TAURI_SIGNING_PRIVATE_KEY) { $buildArgs += @("--config", "src-tauri/tauri.release.conf.json") }
    Invoke-Checked "pnpm.cmd" ($buildArgs + @("--", "--locked"))
    $bundleDir = "target/$target/release/bundle/nsis"
    $installers = Get-ChildItem -Path $bundleDir -Filter "*-setup.exe"
    if (!$installers) { throw "No NSIS installer in $bundleDir" }
    $installers | Get-FileHash -Algorithm SHA256
} finally {
    Pop-Location
}
