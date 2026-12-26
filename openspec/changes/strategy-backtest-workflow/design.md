## Decisions

### 在 GitHub Actions 跑，不在本機或雲端 Claude 環境

FinLab 憑證已在 repo secrets，每日同步也在 Actions 跑；在這裡跑不必搬動憑證，也不必改雲端環境的網路設定。

### 持倉不再 resample，隔日開盤成交

各策略 `get_positions()` 已 reindex 到自己的換股日（多數為月營收公布日，fan_breakout 為日頻）。`resample=None` 讓 sim 依持倉 index 換股；`trade_at_price='open'` 與 `strategy_trades` 的計價一致。手續費 0.1425%、證交稅 0.3%，不打折。

### 共用 StrategyDataCache

和每日 StrategySignalStep 同一份快取，資料下載量約等於一次每日策略步驟，避免多吃 FinLab 每日流量。

### 單一策略失敗只記錄

比照 StrategySignalStep：一個策略例外不影響其他；全部失敗時腳本回傳 1 讓 run 顯示失敗。

## Risks

- FinLab 流量：每次觸發約多一次每日策略步驟的下載量，同一天觸發多次會累加。
- 執行時間：資料下載加 9 個策略回測，預估 10–30 分鐘，timeout 設 90 分鐘。
