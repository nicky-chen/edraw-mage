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
    Invoke-Checked "pnpm.cmd" @("tauri", "build", "--target", $target, "--bundles", "nsis", "--", "--locked")
    $bundleDir = "target/$target/release/bundle/nsis"
    $installers = Get-ChildItem -Path $bundleDir -Filter "*-setup.exe"
    if (!$installers) { throw "No NSIS installer in $bundleDir" }
    $installers | Get-FileHash -Algorithm SHA256
} finally {
    Pop-Location
}
