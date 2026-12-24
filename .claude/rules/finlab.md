---
paths:
  - "ETF/**"
---

# FinLab 量化分析（台股）

> **paths-scoped**：碰到 `ETF/**` 時自動載入。2026-12-24 自全域 `~/.claude/CLAUDE.md` 搬來，原文沒有改寫；本專案 `uv.lock` 鎖 finlab **2.2.16**，下面的 2.2 陷阱適用。做台股分析、選股、回測但沒碰 `ETF/` 檔案時，要主動 Read 這份。

涉及台股分析、選股、回測、資金流向、法人動向 → 自動套用 **finlab** + **taiwan-strategy** + **finlab-crawler** skill，直接執行取得真實數據。
- **finlab**：API 用法、回測語法、FinLabDataFrame 操作
- **taiwan-strategy**：交易策略觀念、大師選股法、VectorBT、162 篇策略筆記
- **finlab-crawler**：254 篇 FinLab 官方部落格文章，策略實例與教學
執行環境：`uv run --with "finlab>=2.2.16" python <script>`，Token：環境變數 `FINLAB_API_TOKEN`

## FinLab API 陷阱（實測，以已安裝原始碼為準）
- **≥2.2 禁止直接改 `FinlabDataFrame.index`／`.columns`**（拋 AttributeError 防前視）；確需平移索引（如月底收盤移到次月）先 `pd.DataFrame(df)` 再處理
- `verify_strategy(strategy)` 的 `strategy` 必須是**零參數、回傳 `sim()` Report** 的函式（skill 文件兩處寫法矛盾，以 `finlab/verify.py` 為準）；策略內要自行 `data.get` 截斷才生效
- `sim()` **沒有滑價參數**；滑價敏感度用 `fee_ratio = 手續費 + 每邊滑價` 模擬

## FinLab CLI 使用方式

> 直接打 `finlab` 無效（anaconda 版本缺依賴），必須透過 `uv run`：

```bash
uv run --with "finlab>=2.2.16" python -m finlab <指令>
```

| 指令 | 說明 |
|------|------|
| `login` | 瀏覽器登入取得 session |
| `logout` | 登出並清除 credentials |
| `status` | 查看目前登入狀態 |
| `token` | 匯出 credentials（headless / CI 環境用）|
| `migrate` | 從舊版 `FINLAB_API_TOKEN` 環境變數遷移 |
