<#
.SYNOPSIS
  Install the DeepSeek Harness Antigravity plugin into ~/.gemini/config/plugins/deepseek-harness.
  Automatically configures mcp_config.json to use `node`, `agy-node`, or DeepSeek Harness's
  bundled node.exe so the MCP server works out of the box on Windows.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE '.gemini\config\plugins\deepseek-harness')
)

$ErrorActionPreference = 'Stop'
$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Installing DeepSeek Harness plugin for Antigravity..." -ForegroundColor Cyan
Write-Host "  Source: $SourceDir"
Write-Host "  Target: $TargetDir"

New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

$ItemsToCopy = @(
    'plugin.json',
    'README.md',
    'README.en.md',
    'LICENSE',
    'mcp_config.json',
    'assets',
    'scripts',
    'skills',
    'agents',
    'rules'
)

foreach ($item in $ItemsToCopy) {
    $src = Join-Path $SourceDir $item
    if (Test-Path -LiteralPath $src) {
        $dst = Join-Path $TargetDir $item
        if (Test-Path -LiteralPath $dst) {
            Remove-Item -LiteralPath $dst -Recurse -Force
        }
        Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
    }
}

# Remove obsolete files left over from earlier plugin versions
foreach ($obsolete in @('README.zh-CN.md')) {
    $obsPath = Join-Path $TargetDir $obsolete
    if (Test-Path -LiteralPath $obsPath) {
        Remove-Item -LiteralPath $obsPath -Recurse -Force
    }
}

# Resolve the best Node.js runtime available for mcp_config.json
$NodeCmd = $null
if (Get-Command node -ErrorAction SilentlyContinue) {
    $NodeCmd = 'node'
} elseif (Get-Command agy-node -ErrorAction SilentlyContinue) {
    $NodeCmd = 'agy-node'
} else {
    $lnk = Join-Path $env:USERPROFILE 'Desktop\DeepSeek Harness.lnk'
    if (Test-Path -LiteralPath $lnk -PathType Leaf) {
        try {
            $sh = New-Object -ComObject WScript.Shell
            $target = ($sh.CreateShortcut($lnk)).TargetPath
            if ($target) {
                $bundled = Join-Path (Split-Path -Parent $target) 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
                if (Test-Path -LiteralPath $bundled -PathType Leaf) { $NodeCmd = $bundled }
            }
        } catch {}
    }
}

if ($NodeCmd -and $NodeCmd -ne 'node') {
    $McpConfigPath = Join-Path $TargetDir 'mcp_config.json'
    $cfg = Get-Content -LiteralPath $McpConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $cfg.mcpServers.commander.command = $NodeCmd
    $json = $cfg | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText($McpConfigPath, $json + "`n", [Text.UTF8Encoding]::new($false))
    Write-Host "  Configured MCP server runtime -> $NodeCmd (global node not on PATH)" -ForegroundColor Yellow
} elseif ($NodeCmd -eq 'node') {
    Write-Host "  Configured MCP server runtime -> node" -ForegroundColor Green
} else {
    Write-Warning "Neither node, agy-node, nor bundled node.exe was found on PATH. Install Node.js >= 20 or edit $TargetDir\mcp_config.json."
}

Write-Host ""
Write-Host "Done! Antigravity discovers plugins in ~/.gemini/config/plugins automatically." -ForegroundColor Green
Write-Host "Open Customizations -> Installed in Antigravity to inspect DeepSeek Harness, or run /deepseek-harness in chat."
