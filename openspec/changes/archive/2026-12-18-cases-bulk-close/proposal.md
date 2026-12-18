## Why

代書每次結案都要點進 `/cases/[id]`、把狀態下拉改成「結案」再整張表單送出；月底一次要結好幾件時非常費工。需要在 `/cases` 列表直接勾選多件、一次結案（類似購物車結帳），並能整批恢復誤結的案件。

## What Changes

- `/cases`「承辦中」與「已結案」分頁的案件列表，每列案號格加入勾選框；只有本人擁有的案件可勾選，他人分享的唯讀案件不顯示勾選框。
- 勾選至少一件後，畫面底部中央浮現「選取列」（購物車列）：顯示已選件數、案號摘要、「清空」與主要動作按鈕（承辦中分頁為「✓ 結案」，已結案分頁為「↺ 恢復承辦」）。
- 按下主要動作先跳確認視窗，列出每件案號與買賣方，確認後才執行。
- 新增 Server Action：批次把選取案件的 `status` 改為 `Closed`（或恢復為 `Processing`），並逐件觸發 Google 行事曆同步（結案刪除事件、恢復重建事件），與案件詳情頁儲存後的行為一致。
- 執行結果逐件回報：狀態更新失敗、無權更新（RLS 擋下）的案件明確列出，不靜默略過；行事曆同步失敗只提示、不回滾狀態。完成後列表重新整理並清空選取。

## Non-Goals (optional)

（見 design.md 的 Goals / Non-Goals）

## Capabilities

### New Capabilities

- `cases-bulk-status`: `/cases` 列表的多選批次結案與批次恢復承辦，含選取規則、選取列、確認流程、結果回報與行事曆同步。

### Modified Capabilities

（無）

## Impact

- src/app/cases/page.tsx（以分頁為 key 包入批次操作範圍元件）
- src/lib/cases/caseTabs.ts（新增 bulkStatusModeFor：分頁 → 批次模式）
- src/components/features/cases/case-list/CaseTableRow.tsx（案號格加入勾選框元件）
- src/app/actions/caseBulkStatus.ts（新增 Server Action，批次更新狀態＋行事曆同步）
- src/services/calendarSyncService.ts（僅呼叫既有 syncCase，不修改）
- src/lib/constants/caseConstants.ts（使用既有 CASE_STATUS_CLOSED / CASE_STATUS_ACTIVE，不修改）
- 新增 client 元件：src/components/features/cases/bulk-status/ 底下的選取 Context、勾選框、選取列、確認視窗
- 無資料庫 schema 變更、無新套件
