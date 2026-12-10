/*
 * 净帧 · 本地服务启动脚本（PowerShell 版）
 * 双击运行，会把本机与局域网地址都打印出来，手机连同一 Wi-Fi 即可访问。
 */
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$serverDir = Join-Path $root 'server'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "`n  没找到 Node.js，请先安装 18+ 版本：https://nodejs.org`n" -ForegroundColor Yellow
  Read-Host '按回车退出'
  exit 1
}

# 放行防火墙（仅本机端口，需要管理员权限才会成功；失败也不影响本机使用）
try {
  $rule = Get-NetFirewallRule -DisplayName 'CleanFrame-8787' -ErrorAction SilentlyContinue
  if (-not $rule) {
    New-NetFirewallRule -DisplayName 'CleanFrame-8787' -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow | Out-Null
    Write-Host '  已放行防火墙端口 8787（手机才能连上）' -ForegroundColor Green
  }
} catch {
  Write-Host '  提示：未放行防火墙，手机可能连不上；本机浏览器不受影响。' -ForegroundColor DarkYellow
}

Set-Location $serverDir
node server.mjs
