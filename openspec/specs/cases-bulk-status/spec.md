# cases-bulk-status Specification

## Purpose

Lets a scrivener select multiple cases directly in the `/cases` list and close them (or reopen closed ones) in one confirmed action, instead of opening each case detail page to change its status one by one.

## Requirements

### Requirement: Case selection eligibility

The `/cases` list SHALL render a selection checkbox in the case-number cell of each row only on the 承辦中 (`status=Processing`) and 已結案 (`status=Closed`) tabs. A row SHALL show the checkbox only when the case is owned by the current user (`isOwnedByCurrentUser !== false`); read-only cases shared by another user SHALL NOT show a checkbox. Selection state SHALL be held in client memory only and SHALL NOT be persisted to the database or browser storage.

#### Scenario: Owned case on the Processing tab is selectable

- **WHEN** the user views `/cases?status=Processing` and a row's case is owned by the user
- **THEN** that row shows an unchecked checkbox in its case-number cell
- **AND** clicking the checkbox toggles the case into or out of the selection without navigating to the case detail page

#### Scenario: Shared read-only case is not selectable

- **WHEN** a row's case has `isOwnedByCurrentUser === false`
- **THEN** that row shows no checkbox

#### Scenario: Other tabs show no checkbox

- **WHEN** the user views the Memo, Timeline, Pending or HandoverFee tab
- **THEN** no selection checkbox is rendered anywhere on the page

#### Scenario: Selection is cleared on navigation

- **WHEN** the user has selected cases and then switches tab or reloads the page
- **THEN** the selection is empty and no checkbox is checked


<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->

---
### Requirement: Selection bar

When at least one case is selected, the page SHALL show a selection bar fixed at the bottom center of the viewport containing: the selected count, a summary of the selected case numbers (at most 3 shown, the rest summarized as "等 N 件"), a 清空 button that empties the selection, and one primary action button. On the 承辦中 tab the primary action SHALL be 結案; on the 已結案 tab it SHALL be 恢復承辦. When the selection is empty the bar SHALL NOT be rendered. The bar SHALL NOT overlap the existing bottom-right `QuickScrollNavigator` buttons.

#### Scenario: Bar appears with the right action

- **WHEN** the user selects 2 cases on the 承辦中 tab
- **THEN** the selection bar shows "已選 2 件", both case numbers, a 清空 button and a 結案 button

#### Scenario: Case-number summary is truncated

- **WHEN** 5 cases are selected
- **THEN** the bar shows the first 3 case numbers followed by "等 5 件"

#### Scenario: Clearing hides the bar

- **WHEN** the user clicks 清空
- **THEN** every checkbox becomes unchecked and the selection bar disappears


<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->

---
### Requirement: Bulk action confirmation

Clicking the primary action SHALL open a confirmation dialog listing every selected case with its case number, buyer name and seller name, and the action to be applied. The status change SHALL be executed only after the user confirms; cancelling SHALL close the dialog and keep the selection unchanged. While the action is running the confirm button SHALL be disabled to prevent double submission.

#### Scenario: Cancel keeps selection

- **WHEN** the user opens the confirmation dialog and clicks 取消
- **THEN** no case status changes and the same cases remain selected

#### Scenario: Confirm runs once

- **WHEN** the user clicks 確認 and the request is still pending
- **THEN** the confirm button is disabled and a second click sends no additional request


<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->

---
### Requirement: Bulk close and reopen execution

The system SHALL provide a Server Action `setCasesStatus(caseIds, targetStatus)` where `targetStatus` is `CASE_STATUS_CLOSED` or `CASE_STATUS_ACTIVE` from `src/lib/constants/caseConstants.ts`. It SHALL validate input (1 to 100 UUIDs, no other status values), require an authenticated user, and update `status` and `updated_at` of the given cases using the RLS-bound server Supabase client (`src/lib/supabase/server.ts`), never the service-role client. The default `/cases` milestone ordering SHALL remain unchanged.

#### Scenario: Close selected cases

- **WHEN** the user confirms 結案 for 3 owned cases on the 承辦中 tab
- **THEN** those 3 cases have `status = 'Closed'` in the database
- **AND** after the page refreshes they no longer appear on the 承辦中 tab and appear on the 已結案 tab

#### Scenario: Reopen closed cases

- **WHEN** the user confirms 恢復承辦 for 2 cases on the 已結案 tab
- **THEN** those 2 cases have `status = 'Processing'` and appear on the 承辦中 tab

#### Scenario: Invalid input is rejected

- **WHEN** the action receives an empty id list, more than 100 ids, a non-UUID id, or a target status other than Closed/Processing
- **THEN** it returns an error result without updating any case

#### Scenario: Unauthenticated call is rejected

- **WHEN** the action is called without a signed-in user
- **THEN** it returns an error result without updating any case


<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->

---
### Requirement: Per-case result reporting

The action SHALL return, for the request, which case ids were updated and which were not. A case id that the update did not affect (for example blocked by RLS or not found) SHALL be reported as not updated rather than silently counted as success. A database error SHALL be returned as an error result with its message. After the action completes, the page SHALL show a result message, refresh the list, and clear the selection of successfully updated cases; cases that failed SHALL stay selected.

#### Scenario: Partial failure is surfaced

- **GIVEN** the user selected cases A, B and C, and the update affects only A and B
- **WHEN** the action completes
- **THEN** the result reports A and B as updated and C as not updated
- **AND** the page shows a message naming C's case number as failed
- **AND** C remains selected while A and B are cleared from the selection

#### Scenario: Database error is surfaced

- **WHEN** the Supabase update returns an error
- **THEN** the page shows an error message containing the reason and no selection is cleared


<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->

---
### Requirement: Calendar sync after bulk status change

After updating statuses, the action SHALL call the existing `syncCase` calendar sync once for each updated case, so closed cases have their Google Calendar events removed and reopened cases have them recreated, consistent with saving a case from its detail page. A calendar sync failure or `needs_reauth` result SHALL NOT roll back the status change; the action SHALL report the case ids whose calendar sync did not return `ok`, and the page SHALL show a non-blocking warning for them.

#### Scenario: Calendar events removed on close

- **WHEN** a case with synced calendar events is bulk-closed
- **THEN** `syncCase` is invoked for that case after its status becomes Closed

#### Scenario: Calendar failure does not undo the close

- **GIVEN** `syncCase` returns `needs_reauth` for case A
- **WHEN** the bulk close completes
- **THEN** case A still has `status = 'Closed'`
- **AND** the page shows a warning that case A's calendar was not synced

<!-- @trace
source: cases-bulk-close
updated: 2026-12-18
code:
  - src/lib/cases/caseTabs.ts
  - src/components/features/cases/bulk-status/CaseSelectionBar.tsx
  - src/components/features/cases/bulk-status/CaseBulkConfirmDialog.tsx
  - src/components/features/cases/bulk-status/CaseSelectCheckbox.tsx
  - src/components/features/cases/bulk-status/CaseSelectionContext.tsx
  - src/app/cases/page.tsx
  - src/components/features/cases/bulk-status/useBulkStatusSubmit.ts
  - src/components/features/cases/case-list/CaseTableRow.tsx
  - src/app/actions/caseBulkStatus.ts
  - src/components/features/cases/bulk-status/CaseBulkStatusScope.tsx
tests:
  - src/app/actions/__tests__/caseBulkStatus.test.ts
  - src/components/features/cases/bulk-status/__tests__/CaseSelectionBar.test.tsx
  - src/components/features/cases/bulk-status/__tests__/CaseSelection.test.tsx
  - src/lib/cases/__tests__/caseTabs.test.ts
-->