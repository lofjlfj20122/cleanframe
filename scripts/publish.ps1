# 净帧 · 一键发布
# 双击桌面上的「净帧-发布.bat」即可，不需要在窗口里敲任何命令。

$ErrorActionPreference = 'Continue'
$root = 'E:\deepseek\cleanframe'
$env:Path += ';C:\Program Files\Git\cmd;C:\Program Files\GitHub CLI'
Set-Location $root

function Line { Write-Host ('─' * 46) -ForegroundColor DarkGray }
function Ok   ($m) { Write-Host "  ✔ $m" -ForegroundColor Green }
function No   ($m) { Write-Host "  ✘ $m" -ForegroundColor Red }
function Info ($m) { Write-Host "  · $m" -ForegroundColor Gray }
function Pause-Exit { Read-Host '按回车退出' | Out-Null; exit 1 }

# 用退出码判断登录状态。不能用字符串匹配：
# 未登录时 gh 会输出 "not logged into any GitHub hosts"，
# 里面正好含 "logged in"，会误判成已登录。
function Test-Auth {
    gh auth status *> $null
    return ($LASTEXITCODE -eq 0)
}

Write-Host ''
Write-Host '  净帧 · 一键发布到 GitHub' -ForegroundColor Cyan
Line

# ---------- 0. 自检 ----------
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { No '找不到 gh，请确认 GitHub CLI 已安装'; Pause-Exit }
if (-not (Test-Path (Join-Path $root 'apk\净帧-1.0.0.apk'))) { No '找不到安装包 apk\净帧-1.0.0.apk'; Pause-Exit }
Ok '环境检查通过'

# ---------- 1. 登录 ----------
Line
if (-not (Test-Auth)) {
    Write-Host '  需要登录 GitHub（只做一次）' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '  接下来屏幕上会出现一个 8 位码，浏览器会自动打开，' -ForegroundColor Gray
    Write-Host '  把码粘进去、点授权就行。' -ForegroundColor Gray
    Write-Host ''
    gh auth login --hostname github.com --git-protocol https --web
    Write-Host ''
    if (-not (Test-Auth)) {
        No '登录没有完成'
        Write-Host ''
        Write-Host '  可以手动试一次：' -ForegroundColor Yellow
        Write-Host '    gh auth login --web' -ForegroundColor White
        Pause-Exit
    }
    # 让 git 也认这个凭证，否则后面的 push 会再要一次密码
    gh auth setup-git *> $null
}
Ok '已登录 GitHub'

# ---------- 2. 建仓库并推送 ----------
Line
$hasRepo = $false
gh repo view *> $null
if ($LASTEXITCODE -eq 0) { $hasRepo = $true }

if ($hasRepo) {
    Info '仓库已存在，推送最新提交'
    git push -u origin main 2>&1 | ForEach-Object { Info $_ }
} else {
    Info '正在创建公开仓库 cleanframe …'
    gh repo create cleanframe --public --source=. --push 2>&1 | ForEach-Object { Info $_ }
}
if ($LASTEXITCODE -ne 0) {
    No '推送失败，把上面的报错发给我'
    Pause-Exit
}
Ok '代码已推送'

# ---------- 3. 发 Release ----------
Line
$hasRelease = $false
gh release view v1.0.0 *> $null
if ($LASTEXITCODE -eq 0) { $hasRelease = $true }

if ($hasRelease) {
    Info 'v1.0.0 已存在，跳过'
} else {
    Info '正在发布 v1.0.0 并上传安装包 …'
    # 用 ASCII 文件名上传：中文文件名经过 PowerShell → gh.exe 会被控制台编码吞掉，
    # 变成 "-1.0.0.apk" 这种残名
    $relDir = Join-Path $root 'tmp\rel'
    New-Item -ItemType Directory -Force -Path $relDir | Out-Null
    Copy-Item (Join-Path $root 'apk\净帧-1.0.0.apk') (Join-Path $relDir 'cleanframe-1.0.0.apk') -Force
    Copy-Item (Join-Path $root 'apk\使用说明.txt') (Join-Path $relDir 'manual-zh.txt') -Force

    gh release create v1.0.0 'tmp/rel/cleanframe-1.0.0.apk' 'tmp/rel/manual-zh.txt' `
        --title '净帧 1.0.0' `
        --notes '抖音 / 快手 无水印视频与图集提取。本地解析，无广告，无登录，199 KB。详见 README。' 2>&1 | ForEach-Object { Info $_ }
    if ($LASTEXITCODE -eq 0) { Ok 'Release 已发布' } else { No 'Release 失败（代码已推上去，不影响使用）' }
}

# ---------- 4. 关 Issues ----------
Line
# 注意：gh 没有 --disable-issues，只有 --enable-issues=false
gh repo edit --enable-issues=false *> $null
if ($LASTEXITCODE -eq 0) { Ok '已关闭 Issues（避免变成客服）' }

# ---------- 5. 完成 ----------
Line
$url = (gh repo view --json url -q .url 2>$null)
Write-Host ''
Write-Host '  完成！' -ForegroundColor Green
Write-Host ''
if ($url) {
    Write-Host "  仓库地址：$url" -ForegroundColor Cyan
    Write-Host "  下载页  ：$url/releases" -ForegroundColor Cyan
}
Write-Host ''
Write-Host '  接下来：' -ForegroundColor Gray
Write-Host '    1. 打开仓库看 README 和截图是否正常' -ForegroundColor Gray
Write-Host '    2. 传一份 APK 到蓝奏云，链接补进 README 的「安装」小节' -ForegroundColor Gray
Write-Host '       （GitHub 在国内下载慢，它只当源码存档）' -ForegroundColor Gray
Write-Host ''

if ($url) { Start-Process $url }
Read-Host '按回车关闭这个窗口'
