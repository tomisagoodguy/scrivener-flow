## 1. Server Action

- [x] 1.1 新增 `src/app/actions/caseBulkStatus.ts` 的 `setCasesStatus`：Zod 驗證 1–100 個 UUID 與 Closed/Processing、要求登入、以 `server.ts` client 執行 `update(...).in('id', ids).select('id')`，回傳 `SetCasesStatusResult`（updatedIds / notUpdatedIds / error）。（需求：Bulk close and reopen execution、Per-case result reporting；決策：單一 Server Action setCasesStatus 處理結案與恢復）驗證：`yarn test --testPathPatterns caseBulkStatus` 涵蓋驗證失敗、未登入、全成功、部分未更新、DB 錯誤五種情境皆綠燈。
- [x] 1.2 在 `setCasesStatus` 狀態更新後對每個 updatedId 依序呼叫既有 `syncCase`，`status !== 'ok'` 或拋錯者收進 `calendarFailedIds`，不回滾狀態、無空 catch。（需求：Calendar sync after bulk status change；決策：行事曆同步逐件呼叫既有 syncCase 且失敗不回滾）[after: 1.1] 驗證：同一測試檔新增「syncCase 回 needs_reauth 時 updatedIds 仍含該案且 calendarFailedIds 含該案」與「syncCase 對每個 updatedId 各呼叫一次」測試綠燈。

## 2. 選取狀態與勾選框

- [x] 2.1 新增 `src/components/features/cases/bulk-status/CaseSelectionContext.tsx`：`CaseSelectionProvider`（prop `mode: 'close' | 'reopen' | null`）與 `useCaseSelection`，提供 `selected`、`toggle`、`isSelected`、`clear`、`removeMany`，狀態只存在記憶體。（需求：Case selection eligibility；決策：選取狀態用 React Context 而非 Zustand）驗證：Jest 測試 toggle 加入/移除、clear 清空、removeMany 只移除指定 id。
- [x] 2.2 新增 `CaseSelectCheckbox` 並在 `CaseTableRow` 案號格渲染：僅在 Provider `mode` 非 null 且 `isOwnedByCurrentUser !== false` 時顯示；點擊只切換選取、阻止冒泡不跳頁。（需求：Case selection eligibility；決策：勾選框抽成獨立元件放在案號格）[after: 2.1] 驗證：Jest 測試「唯讀案件無勾選框」「無 Provider 或 mode null 不渲染」「點擊切換選取」綠燈；既有 `OvertimeClaimButton.test.tsx` 仍綠燈。

## 3. 選取列與確認視窗

- [x] 3.1 新增 `CaseSelectionBar`：選取 ≥1 件時固定於底部中央，顯示「已選 N 件」、最多 3 個案號＋「等 N 件」、清空、依 mode 顯示「✓ 結案」或「↺ 恢復承辦」；選取為空不渲染。（需求：Selection bar；決策：選取列固定於底部中央並以 sonner 回報結果）[after: 2.1] 驗證：Jest 測試 2 件顯示兩個案號、5 件顯示「等 5 件」、按清空後列消失。
- [x] 3.2 新增 `CaseBulkConfirmDialog` 並由選取列開啟：列出每件案號＋買賣方；取消不變更選取；確認後呼叫 `setCasesStatus`、執行中按鈕 disabled，依結果顯示 sonner toast（成功/部分未更新列出案號/行事曆警告/錯誤），`router.refresh()` 並 `removeMany(updatedIds)`。（需求：Bulk action confirmation、Per-case result reporting；決策：選取列固定於底部中央並以 sonner 回報結果）[after: 1.2, 3.1] 驗證：Jest（mock action 與 sonner）測試取消不呼叫 action、送出中按鈕 disabled 且不重複呼叫、部分失敗時未更新的案件仍在選取中。

## 4. 頁面整合與驗收

- [x] 4.1 在 `src/app/cases/page.tsx` 用 `CaseSelectionProvider` 包住列表表格並渲染 `CaseSelectionBar`：承辦中分頁 mode=`close`、已結案分頁 mode=`reopen`、其他分頁不包；預設排序與排序按鈕不變。（需求：Case selection eligibility、Selection bar；決策：選取狀態用 React Context 而非 Zustand）[after: 2.2, 3.2] 驗證：`yarn tsc --noEmit` 通過、`yarn eslint` 改動檔無新錯誤、`yarn test --testPathPatterns "bulk-status|caseBulkStatus|case-list"` 全綠。
- [x] 4.2 實跑驗收：dev server 登入後在 `/cases` 勾 2 件測試案件 → 結案 → 確認移至已結案分頁 → 在已結案分頁勾選 → 恢復承辦 → 回到承辦中；確認唯讀分享案件無勾選框、點勾選框不跳頁、選取列不遮右下導覽鈕，記錄 3 件結案耗時。（需求：Bulk close and reopen execution、Calendar sync after bulk status change；決策：行事曆同步逐件呼叫既有 syncCase 且失敗不回滾）[after: 4.1] 驗證：把操作步驟、結果與耗時寫回本任務下方，供 verify 讀取。
  - 實跑結果（2026-12-18，使用者在登入後的 dev server 手動驗收）：勾 2 件 → ✓ 結案 → 移至已結案分頁、行事曆事件刪除；已結案分頁勾回 → ↺ 恢復承辦 → 回到承辦中、行事曆事件重建；點勾選框不跳頁、分享唯讀案件無勾選框、選取列不遮右下導覽鈕。使用者回報「沒問題」。3 件結案耗時未另行計時。
  - 自動化證據：`yarn test --testPathPatterns "bulk-status|caseBulkStatus|case-list|caseTabs"` 5 suites / 55 tests 通過；`yarn tsc --noEmit` 通過；改動檔 `yarn eslint` 0 錯誤。
  - verify 後補強（2026-12-18）：`page.tsx` 的 `CaseBulkStatusScope` 加 `key={String(statusParam)}`，換分頁必定重新掛載清空選取；新增測試「Selection is cleared on navigation」（拿掉 key 時 1 failed、還原後 13 passed）。相關測試 5 suites / 56 tests 通過，tsc、eslint 乾淨。
  - review 後修正（2026-12-18）：`setCasesStatus` 行事曆同步改為 `buildContext()` 只建一次、`syncCase(id, ctx)` 共用；連線失敗或途中 `needs_reauth` 即停止並把其餘案件列入 `calendarFailedIds`。新增 4 個測試（先 6 failed，修正後通過）；相關測試 5 suites / 59 tests 通過，tsc、eslint 乾淨。
