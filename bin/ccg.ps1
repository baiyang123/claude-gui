# ccg —— 在任意目录唤起 多引擎终端（PowerShell 版，等价于 bin\ccg.cmd）
param([string]$Path = "", [switch]$Bg)

$here = Split-Path -Parent $PSScriptRoot
$node = "node"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  $node = Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"
}
$args2 = @()
if ($Path) { $args2 += $Path }
if ($Bg) { $args2 += "--bg" }
& $node (Join-Path $here "cli.mjs") @args2
