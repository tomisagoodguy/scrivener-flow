## Context

目前結案只能在 `/cases/[id]` 把狀態下拉（`NotesSection` 的 `status` select）改為「結案」後整張表單送出；`caseService.updateCase` 寫入 `cases.status` 後呼叫 `syncCaseToCalendar`，`calendarSyncService.syncCase` 會依 `isClosedStatus` 刪除已結案案件的行事曆事件。

`src/app/cases/page.tsx` 是 Server Component，依 `status` URL param 查詢並排序後，逐列渲染 client 元件 `CaseTableRow`（已 247 行，超過元件 150 行上限，不再往裡塞邏輯）。專案未安裝 Zustand；全站已掛 sonner `<Toaster>`；右下角有全域 `QuickScrollNavigator`。

## Goals / Non-Goals

**Goals:**

- 在 `/cases` 承辦中／已結案分頁多選案件，一次結案或恢復承辦，取代逐件進詳情頁。
- 行為與詳情頁儲存一致：狀態寫入後觸發行事曆同步。
- 每件結果可見，不靜默失敗。

**Non-Goals:**

- 不支援批次改成「解約（Cancelled）」或其他欄位。
- 不提供「全選」與跨分頁/跨重新整理保留選取。
- 不更動 `/cases` 預設排序（印→稅→過→交）與現有分頁、搜尋行為。
- 不改資料庫 schema、不改 RLS policy、不新增套件。
- 不支援對他人分享的唯讀案件操作。

## Decisions

### 選取狀態用 React Context 而非 Zustand

新增 `CaseSelectionProvider`（client），在 `page.tsx` 的列表區外層包住，持有 `Map<caseId, {case_number, buyer_name, seller_name}>`。Context 範圍只限 `/cases` 列表，隨頁面卸載即清空，正好符合「換分頁/重新整理即清空」。替代方案 Zustand：需新增依賴且是全域 store，要另外處理清空時機，否決。

### 勾選框抽成獨立元件放在案號格

新增 `CaseSelectCheckbox`（client），由 `CaseTableRow` 在案號格左上以 absolute 定位渲染，傳入 case 摘要與 `isOwnedByCurrentUser`；元件自行判斷是否顯示並讀寫 Context。`CaseTableRow` 只增加一行渲染，避免繼續膨脹。是否啟用勾選由 Provider 的 `mode`（`'close' | 'reopen' | null`）決定：Provider 不存在或 `mode` 為 null 時勾選框不渲染，使其他分頁自然不出現。

### 單一 Server Action setCasesStatus 處理結案與恢復

新增 `src/app/actions/caseBulkStatus.ts`，`setCasesStatus(caseIds: string[], targetStatus: CaseStatus)`。用 Zod 驗證（1–100 個 UUID；`targetStatus` 只允許 `CASE_STATUS_CLOSED` / `CASE_STATUS_ACTIVE`）。以 `src/lib/supabase/server.ts` 的 client 執行 `update({status, updated_at}).in('id', ids).select('id')`，用回傳的 id 判斷實際被更新的案件；未回傳者（RLS 擋下或不存在）列為未更新。替代方案：前端逐件呼叫既有 `caseService`——會受 Server Action 排隊限制、且無法一次回報，否決。100 件上限為估計值（單頁承辦中案件數遠低於此），僅作防護；實測依據為使用者畫面一頁數十件。

### 行事曆同步逐件呼叫既有 syncCase 且失敗不回滾

狀態更新成功後，先呼叫一次 `buildContext()` 建立 Google 連線（比照 `backfillAll`，review 後修正：避免每件重建 token／行事曆查詢導致 N 次往返與 Vercel 逾時風險），連線不可用時全部列為未同步；連線可用則對每個已更新 id 依序 `await syncCase(id, ctx)`（途中 `needs_reauth` 即停止，其餘列為未同步），以 try/catch 包住；`status !== 'ok'` 或拋錯的 id 收進 `calendarFailedIds`。行事曆是輔助行為，與 `caseService.updateCase` 「同步失敗不中斷儲存」一致，不回滾狀態。依序而非並行，避免同時打 Google API 觸發限流。

### 選取列固定於底部中央並以 sonner 回報結果

`CaseSelectionBar`（client）以 `fixed bottom-6 left-1/2 -translate-x-1/2` 定位，最大寬度限制，避開右下角 `QuickScrollNavigator`。確認視窗 `CaseBulkConfirmDialog` 列出案號＋買賣方。完成後用 sonner `toast.success / toast.error / toast.warning` 顯示結果，呼叫 `router.refresh()`，並只把成功更新的 id 從選取移除。

## Implementation Contract

**行為**：在 `/cases?status=Processing`（或未帶 status 的預設承辦中）與 `/cases?status=Closed`，本人擁有的案件列案號格出現勾選框；勾選 ≥1 件時底部中央出現選取列（已選 N 件、最多 3 個案號＋「等 N 件」、清空、結案／恢復承辦）；按主要動作開確認視窗，確認後更新狀態、同步行事曆、toast 回報、列表重新整理。

**介面**：

```ts
// src/app/actions/caseBulkStatus.ts ('use server')
export interface SetCasesStatusResult {
  ok: boolean;              // false 表示驗證失敗、未登入或 DB 錯誤
  error?: string;           // ok=false 時的原因
  updatedIds: string[];     // 實際被更新的案件
  notUpdatedIds: string[];  // 要求了但未被更新（RLS / 不存在）
  calendarFailedIds: string[]; // 已更新但行事曆同步未回 ok
}
export async function setCasesStatus(caseIds: string[], targetStatus: CaseStatus): Promise<SetCasesStatusResult>;
```

Context（`src/components/features/cases/bulk-status/CaseSelectionContext.tsx`）提供 `mode`、`selected`、`toggle(caseSummary)`、`isSelected(id)`、`clear()`、`removeMany(ids)`。

**失敗模式**：驗證失敗/未登入/DB 錯誤 → `ok=false` + `error`，不更新任何案件，前端 `toast.error` 且不清選取。部分未更新 → `toast.warning` 列出未更新案號，保留其選取。行事曆失敗 → `toast.warning` 列出案號，不回滾。不得有空 catch。

**驗收**：
- Jest：`setCasesStatus` 單元測試（mock supabase 與 `syncCase`）涵蓋：驗證失敗、未登入、全成功、部分未更新、DB 錯誤、行事曆失敗不回滾。
- Jest + Testing Library：Context/勾選框/選取列測試涵蓋：唯讀案件無勾選框、mode null 不渲染、案號摘要截斷、清空、取消確認不變更、送出中按鈕 disabled。
- `yarn tsc --noEmit`、`yarn eslint <改動檔>` 無新錯誤。
- 實跑：dev server 上 `/cases` 勾選 → 結案 → 該案移到已結案分頁 → 恢復承辦 → 回到承辦中；結果寫回 tasks.md。

**範圍內**：上述 Provider、勾選框、選取列、確認視窗、Server Action 及測試；`page.tsx` 包 Provider 與渲染選取列；`CaseTableRow` 加一行渲染勾選框。
**範圍外**：Non-Goals 所列各項；`caseService`、`calendarSyncService` 內部邏輯不修改。

## Risks / Trade-offs

- [依序同步行事曆，件數多時較慢（每件一次 Google API 往返，估計 <1 秒/件，未實測）] → 按鈕顯示處理中並 disabled；實跑時記錄 3 件耗時，若單件 >2 秒再評估並行。（2026-12-18 手動驗收未計時，使用者體感無異常，接受未計時；日後若反映變慢再量測。）
- [RLS 對被分享者的 UPDATE 行為未逐一確認] → 不依賴錯誤訊息，改以 `.select('id')` 回傳比對，未更新者一律回報。
- [勾選框放在案號格可能誤觸案號連結] → 勾選框 `onClick` 阻止冒泡、與連結分開的點擊區，並在實跑驗證點勾選不會跳頁。

## Migration Plan

純前端＋Server Action，無 schema 變更；部署即生效，回滾以 git revert 即可。
