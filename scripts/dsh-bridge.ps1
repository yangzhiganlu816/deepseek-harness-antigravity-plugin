<#
.SYNOPSIS
  Cross-environment Windows launcher for dsh-bridge.mjs.
  Automatically locates Node.js (PATH -> agy-node -> DeepSeek Harness bundled node.exe)
  so Antigravity skills work even when Node.js is not installed globally.
#>
$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BridgeJs = Join-Path $ScriptDir 'dsh-bridge.mjs'

function Resolve-NodeBinary {
    if ($env:DSH_NODE_BIN -and (Test-Path -LiteralPath $env:DSH_NODE_BIN -PathType Leaf)) {
        return $env:DSH_NODE_BIN
    }
    foreach ($cmd in @('node', 'agy-node')) {
        $found = Get-Command $cmd -ErrorAction SilentlyContinue
        if ($found) { return $found.Source }
    }
    # Check Windows Registry for DeepSeek Harness Desktop install
    try {
        $key = Get-ItemProperty -Path 'HKCU:\Software\DeepSeekHarness\Command' -Name 'Directory' -ErrorAction SilentlyContinue
        if ($key -and $key.Directory) {
            $bundled = Join-Path (Resolve-Path (Join-Path $key.Directory '..\..')).Path 'primary-runtime\dependencies\node\bin\node.exe'
            if (Test-Path -LiteralPath $bundled -PathType Leaf) { return $bundled }
        }
    } catch {}

    # Check Desktop shortcut
    $lnk = Join-Path $env:USERPROFILE 'Desktop\DeepSeek Harness.lnk'
    if (Test-Path -LiteralPath $lnk -PathType Leaf) {
        try {
            $sh = New-Object -ComObject WScript.Shell
            $target = ($sh.CreateShortcut($lnk)).TargetPath
            if ($target) {
                $bundled = Join-Path (Split-Path -Parent $target) 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
                if (Test-Path -LiteralPath $bundled -PathType Leaf) { return $bundled }
            }
        } catch {}
    }

    foreach ($candidate in @(
        (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'),
        'C:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe',
        'D:\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe',
        'C:\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

$NodeBin = Resolve-NodeBinary
if (-not $NodeBin) {
    Write-Error "Could not locate Node.js, agy-node, or DeepSeek Harness bundled node.exe. Set DSH_NODE_BIN or install Node.js >= 20."
    exit 1
}

& $NodeBin $BridgeJs @args
exit $LASTEXITCODE
