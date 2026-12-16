# 把兩個專案共用的 Claude Code 設定裝到這台電腦的 ~/.claude（全域，所有專案都吃得到）。
# 用法：在 scrivener-flow repo 根目錄執行  powershell -ExecutionPolicy Bypass -File .claude/global/install.ps1
# 只複製檔案；~/.claude/settings.json 不自動改，最後會印出要加的 Stop hook。
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$dest = Join-Path $HOME '.claude'

New-Item -ItemType Directory -Force (Join-Path $dest 'hooks') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $dest 'rules\shared') | Out-Null

Copy-Item (Join-Path $repo '.claude\hooks\verify_gate.py') (Join-Path $dest 'hooks\verify_gate.py') -Force
Copy-Item (Join-Path $repo '.claude\global\rules\*.md') (Join-Path $dest 'rules\shared') -Force

Write-Host "已複製："
Get-ChildItem (Join-Path $dest 'hooks\verify_gate.py'), (Join-Path $dest 'rules\shared\*.md') | ForEach-Object { Write-Host "  $($_.FullName)" }
Write-Host ""
Write-Host "下一步：打開 $dest\settings.json，在 hooks 裡加上這段（已經有 hooks 就把 Stop 併進去）："
Write-Host @'
"hooks": {
  "Stop": [
    {
      "hooks": [
        {
          "type": "command",
          "command": "PYTHONUTF8=1 python \"$USERPROFILE/.claude/hooks/verify_gate.py\"",
          "statusMessage": "驗證 gate：檢查本輪改碼是否有跑測試",
          "timeout": 15
        }
      ]
    }
  ]
}
'@
