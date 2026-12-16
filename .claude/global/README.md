# 全域共用的 Claude Code 設定

這個資料夾放「跟專案無關、每個專案都適用」的設定來源，裝到自己電腦的 `~/.claude/` 後，scrivener-flow、破關地圖（exampleSite）和以後的新專案都會載入。

| 檔案 | 裝到 | 作用 |
| --- | --- | --- |
| `../hooks/verify_gate.py` | `~/.claude/hooks/verify_gate.py` | Stop hook：本輪改了程式碼卻沒跑測試，擋一次（第二次結束放行） |
| `rules/judgment-rubrics.md` | `~/.claude/rules/shared/` | 何時升級模型、何時算完成、何時該問、方向錯的訊號、Windows 編碼 checklist |
| `rules/model-dispatch.md` | `~/.claude/rules/shared/` | 派 subagent 的守則 |

- `rules/` 兩檔是 `.claude/rules/` 同名檔的全域版，拿掉了只屬於 scrivener-flow 的指令（yarn、ETF、finlab、Prisma）。**改其中一邊時，另一邊也要同步。**
- scrivener-flow 自己仍保留完整版和專案層的 Stop hook（雲端 session 也吃得到）。為了不重複載入：
  - `.claude/settings.json` 的 `claudeMdExcludes` 排除 `**/.claude/rules/shared/**`，在本 repo 只讀專案版
  - `verify_gate.py` 發現專案自己也有一份時，全域那份直接讓出，不會擋兩次
- 安裝：在 repo 根目錄跑 `powershell -ExecutionPolicy Bypass -File .claude/global/install.ps1`，再照它印出的內容把 Stop hook 加進 `~/.claude/settings.json`。
- 使用者層 `~/.claude/rules/` 是官方支援的位置（code.claude.com/docs/en/memory「User-level rules」），子資料夾也會讀到。
