# Loan for a project group (F2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask "Is this loan for a project group?" (Yes/No, required) during member checkout and store the answer on the loan, showing it to admins and the member.

**Architecture:** One nullable boolean `loan_requests.for_project_group` (null = "Not recorded"). The answer is collected on the return-date step, carried in route state through sign-agreement and availability, and inserted by `submitLoanRequest` with the request row. Read back through the existing admin (`fetchLoanDetail`) and member (`fetchMemberLoanItem`) loaders.

**Tech Stack:** React 19 + TS, Vite, Supabase (PostgREST, hand-applied SQL migration), Vitest + React Testing Library, CSS Modules.

**Spec:** `docs/superpowers/specs/2026-12-02-loan-project-group-design.md`

## Global Constraints

- Branch `feature/loan-project-group`, based on `origin/main` `41987e7`. Do not touch `feature/loan-extensions` or `fix/extension-cooldown`. Never push to main or merge.
- Required question, **no default selected**; Continue disabled until answered.
- Per request, not per item. Not asked (stored `null`) when the checkout has no hardware item.
- Display text: `Project group loan:` with `Yes` / `No` / `Not recorded` (use exactly these).
- No email, audit-trigger, list-filter or list-column changes. Information only: nothing enforces the extension rule.
- Migration `supabase/migrations/20261203010000_loan_request_project_group.sql`: idempotent, version prefix unique, applied by hand in the SQL editor (never `supabase db push`). Table-level `grant select, insert, update on loan_requests to authenticated` already exists, so no new grant. Members cannot edit a request after submit (guard in `20260925000000_member_loan_actions.sql`), so no new policy.
- No AI attribution lines in commits or PR text. Commits only; no push without being asked.
- Before pushing: `npm run test:run`, `npm run build`, `npm run lint` all pass.
- `Profile` imports use `'../types/index'`; dashboard types use `'../types'`.

## Review Focus

- Consumable-only checkout: the question is hidden, Continue stays enabled, `null` is stored. (Task 2)
- Going Back from sign-agreement to return-date: the question starts unanswered again (route state of that page has no answer), so Continue is disabled until re-picked. No stale answer leaks. (Task 2)
- Submit failure on the availability step keeps the answer in route state so a retry sends it. (Task 2)
- Loans created before the feature (`for_project_group` null / undefined) render "Not recorded" on both admin and member screens, never "No". (Tasks 3, 4)
- Skipped-state guard: landing on sign-agreement/availability directly (no state) still redirects to `/home/checkout`, and an answer of `false` is preserved (not dropped by a truthiness check). (Task 2)

---

### Task 1: Column, type, and submit

**Files:**
- Create: `supabase/migrations/20261203010000_loan_request_project_group.sql`
- Modify: `src/types.ts:112` (`LoanRequest`), `src/lib/loanRequests.ts:70-103` (`SubmitLoanRequestInput`, `submit`)
- Test: `src/test/loanRequests.test.ts`

**Interfaces:**
- Produces: `LoanRequest.for_project_group: boolean | null`; `SubmitLoanRequestInput.forProjectGroup?: boolean | null`. `submit` inserts `for_project_group: input.forProjectGroup ?? null` into `loan_requests`.

- [ ] **Step 1: Write the failing test** in `src/test/loanRequests.test.ts`, following that file's existing supabase mock pattern: `submitLoanRequest` called with `forProjectGroup: true` calls `.insert` on `loan_requests` with `{ user_id, for_project_group: true }`; with it omitted, inserts `for_project_group: null`; with `false`, inserts `false` (not null).
- [ ] **Step 2: Run** `npx vitest run src/test/loanRequests.test.ts` — expect FAIL on the insert payload.
- [ ] **Step 3: Implement** the type field, input field and insert payload. Write the migration: `alter table public.loan_requests add column if not exists for_project_group boolean;` plus a `comment on column` saying null = answered before this existed / not asked.
- [ ] **Step 4: Run** the same test — expect PASS.
- [ ] **Step 5: Commit** — `git add` the four files; message `Loan project group: column, type and submit`.

### Task 2: Ask the question in the checkout flow

**Files:**
- Modify: `src/components/user-dashboard/CheckoutReturnDate.tsx` (+ `.module.css`), `CheckoutSignAgreement.tsx`, `CheckoutAvailability.tsx`
- Test: `src/test/CheckoutReturnDate.test.tsx` (new; copy the render/mocking approach of `CheckoutConfirmHardware.test.tsx`)

**Interfaces:**
- Consumes: `SubmitLoanRequestInput.forProjectGroup` (Task 1).
- Produces: route-state field `forProjectGroup?: boolean` on the checkout state, set by return-date, preserved by sign-agreement, read by availability.

Each of the three `readCheckoutState` functions copies fields explicitly, so an unlisted field is silently dropped: **add `forProjectGroup` to the `CheckoutState` interface and the returned object in all three** (only copy it when `typeof value.forProjectGroup === 'boolean'`, so `false` survives). Sign-agreement's `navigate` already spreads `...checkoutState` forward.

- [ ] **Step 1: Write failing tests** in `CheckoutReturnDate.test.tsx`: (a) with a hardware item and all return dates chosen, Continue is disabled until Yes or No is clicked; (b) clicking No then Continue navigates to `/home/checkout/sign-agreement` with `state.forProjectGroup === false`; Yes gives `true`; (c) a consumable-only checkout shows no question, Continue is enabled, and navigates with `forProjectGroup` undefined.
- [ ] **Step 2: Run** `npx vitest run src/test/CheckoutReturnDate.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement** in `CheckoutReturnDate.tsx`: state `forProjectGroup: boolean | null` (initial `null`); a labelled radio group (legend "Is this loan for a project group?", options Yes / No) rendered inside the items card area only when `hardwareItems.length > 0`; add `forProjectGroup !== null` to `canConfirm` when hardware is present; include it in the `navigate` state in `handleConfirm` only when non-null. Reuse existing CSS Module tokens (match the `.card` / `.cardTitle` styles); add minimal classes for the radio row.
- [ ] **Step 4: Thread the field** through `CheckoutSignAgreement.tsx` and `CheckoutAvailability.tsx` as described above; in `CheckoutAvailability.handleSubmit` pass `forProjectGroup: checkoutState.forProjectGroup ?? null` to `submitLoanRequest`.
- [ ] **Step 5: Run** `npx vitest run src/test` for the checkout tests — expect PASS, including existing ones.
- [ ] **Step 6: Commit** — `Loan project group: ask at checkout and carry the answer to submit`.

### Task 3: Admin display

**Files:**
- Modify: `src/lib/loanRequests.ts` (`LoanDetail` type near line 238, the `select` at line ~308, the mapping near line 405), `src/components/admin-dashboard/LoanDetail.tsx` (main card ~line 509, Extension requested card ~line 443)
- Test: `src/test/LoanDetail.test.tsx`

**Interfaces:**
- Produces: `LoanDetail.forProjectGroup: boolean | null` (field on the admin detail type), mapped from `request.for_project_group ?? null`.

- [ ] **Step 1: Write failing tests** in `LoanDetail.test.tsx` (use its existing detail factory; add `forProjectGroup`): a loan with `true` shows `Project group loan` / `Yes`; `false` shows `No`; `null` shows `Not recorded`; and the "Extension requested" card (existing fixture at ~line 587) also contains the row.
- [ ] **Step 2: Run** `npx vitest run src/test/LoanDetail.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement** `projectGroupLabel(value: boolean | null): 'Yes' | 'No' | 'Not recorded'` in `src/lib/loanRequests.ts` (exported, reused by Task 4 via import), add `for_project_group` to the request `select`, map the field, and render `<DetailRow label="Project group loan" value={projectGroupLabel(detail.forProjectGroup)} />` in the main card after "Requested" and inside the Extension requested card after the `EXTENSION_GROUP_NOTICE` line. Add the field to any other place that builds a `LoanDetail` object literal so `tsc` stays green.
- [ ] **Step 4: Run** the test file — expect PASS.
- [ ] **Step 5: Commit** — `Loan project group: show on admin loan detail and extension card`.

### Task 4: Member display

**Files:**
- Modify: `src/lib/memberLoans.ts` (`MemberLoanItem` type ~line 46, `REQUEST_COLUMNS` line 254, mapping ~line 239), `src/components/user-dashboard/MyLoanDetail.tsx` (render near the date lines, ~line 289)
- Test: `src/test/MyLoanDetail.test.tsx`

**Interfaces:**
- Consumes: `projectGroupLabel` from `src/lib/loanRequests.ts` (Task 3).
- Produces: `MemberLoanItem.forProjectGroup: boolean | null`.

- [ ] **Step 1: Write failing tests** in `MyLoanDetail.test.tsx` (its `item()` factory at ~line 58 gets `forProjectGroup: null` default): `true` renders `Project group loan: Yes`; `null` renders `Project group loan: Not recorded`.
- [ ] **Step 2: Run** `npx vitest run src/test/MyLoanDetail.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement**: add `for_project_group` to `REQUEST_COLUMNS`, map `forProjectGroup: request.for_project_group ?? null`, render one line under the date lines using `projectGroupLabel`. Update every other `MemberLoanItem` literal/factory the compiler flags.
- [ ] **Step 4: Run** the test file — expect PASS.
- [ ] **Step 5: Commit** — `Loan project group: show on the member's loan`.

### Task 5: Docs and full verification

**Files:**
- Modify: `AGENTS.md` (Hardware loans → Loan extensions bullet "The group rule isn't enforced", plus a short "Loan for a project group" paragraph naming the migration)

- [ ] **Step 1:** Update the bullet to say admins now see the member's answer ("Project group loan") on the card, but it still isn't enforced; add a 3-4 sentence paragraph: per request, asked on the return-date step, required, null = "Not recorded", migration `20261203010000_loan_request_project_group.sql` applied by hand.
- [ ] **Step 2: Run** `npm run test:run`, `npm run build`, `npm run lint` — all must pass; report any failure as is.
- [ ] **Step 3: Commit** — `Loan project group: docs`.
- [ ] **Step 4:** Print the migration SQL for the user to paste into the Supabase SQL editor. Do not push; ask first.
