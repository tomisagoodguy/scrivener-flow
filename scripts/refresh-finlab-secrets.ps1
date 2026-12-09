# 重新登入 FinLab，並把 CI 用的三個憑證更新到 GitHub Secrets。
# 用法（在 repo 根目錄）：pwsh scripts/refresh-finlab-secrets.ps1
# 時機：CI 出現「Finlab 憑證失效或未設定（CI 不嘗試瀏覽器登入）」時。
# token 只透過管線傳給 gh，不會顯示在畫面上。

$ErrorActionPreference = 'Stop'
$finlab = @('run', '--with', 'finlab>=2.2.16', 'python', '-m', 'finlab')
$names = @('FINLAB_REFRESH_TOKEN', 'FINLAB_SESSION_ID', 'FINLAB_API_KEY')

gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'gh CLI 尚未登入，請先執行：gh auth login' -ForegroundColor Red
    exit 1
}

Write-Host '步驟 1/3：開啟瀏覽器登入 FinLab（請在瀏覽器完成登入）...' -ForegroundColor Cyan
& uv @finlab login
if ($LASTEXITCODE -ne 0) {
    Write-Host 'FinLab 登入失敗或逾時，請重新執行此腳本。' -ForegroundColor Red
    exit 1
}

Write-Host '步驟 2/3：讀取登入憑證...' -ForegroundColor Cyan
$lines = & uv @finlab token
if ($LASTEXITCODE -ne 0) {
    Write-Host '讀取憑證失敗（finlab token 回傳錯誤），請重新執行此腳本。' -ForegroundColor Red
    exit 1
}
$values = @{}
foreach ($line in $lines) {
    if ($line -match '^(FINLAB_[A-Z_]+)=(.+)$') {
        $values[$Matches[1]] = $Matches[2]
    }
}
$missing = $names | Where-Object { -not $values.ContainsKey($_) }
if ($missing) {
    Write-Host "憑證不完整，缺少：$($missing -join ', ')。請重新執行此腳本。" -ForegroundColor Red
    exit 1
}

Write-Host '步驟 3/3：更新 GitHub Secrets...' -ForegroundColor Cyan
foreach ($name in $names) {
    $values[$name] | gh secret set $name
    if ($LASTEXITCODE -ne 0) {
        Write-Host "更新 $name 失敗。" -ForegroundColor Red
        exit 1
    }
}

Write-Host ''
gh secret list | Select-String 'FINLAB_'
Write-Host ''
Write-Host '完成！以上三個 Secrets 的日期應為今天。' -ForegroundColor Green
Write-Host '驗證：gh workflow run etf_financials.yml'
