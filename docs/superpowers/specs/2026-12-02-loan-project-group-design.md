# Loan for a project group (F2): design

## Intent
Ask the member "Is this loan for a project group?" at checkout and store the
answer with the loan, so admins can see it, notably when reviewing an
extension (extensions are only for project-group loans, a rule today shown as
text and checked by nobody).

## Goals
- One required yes/no answer per checkout, stored on the loan.
- Visible to admins on loan detail and on the "Extension requested" card; read-only on the member's own loan view.
- Loans made before the feature show "Not recorded".

## Non-goals
- Enforcing the extension rule (the answer may feed it later; today it is information only).
- Emails, a Hardware loans list column or filter, editing the answer after submit.
- Guessing the answer from `profiles.project_groups`.

## Approaches
1. **Column on `loan_requests`, asked on the return-date step (chosen).** One nullable boolean, one new control on an existing screen, answer travels in route state to `submitLoanRequest`. Add-ons share the primary item's purpose, so per request is the right grain.
2. Column per `loan_request_items`: repeats the question per add-on and per row for no gain.
3. Separate new checkout step: extra route, title entry and tests for a single click.

## Design
- **Database:** migration `20261203010000_loan_request_project_group.sql`: `alter table loan_requests add column if not exists for_project_group boolean` (null = not recorded). Idempotent. Hand-applied in the SQL editor. Check whether the member insert grant on `loan_requests` is table- or column-level; add a column grant if column-level. No audit trigger change: the existing "submitted" entry is unchanged and the value is not edited afterwards.
- **Member flow:** `CheckoutReturnDate` gets a required Yes / No pair, no default, Continue disabled until chosen; skipped when the checkout has no hardware item (consumables have no return date). The value is added to route state, carried by the later steps (they spread state forward), and passed by the availability step to `submitLoanRequest`, which inserts it with the request.
- **Admin:** `LoanDetail` shows "Project group loan: Yes / No / Not recorded"; the Extension requested card shows the same line next to `EXTENSION_GROUP_NOTICE`.
- **Member:** `MyLoanDetail` shows it read-only.
- **Types / docs:** add the field to the `LoanRequest` type; short AGENTS.md note under Hardware loans and update the "group rule isn't enforced" bullet.
- **Tests:** return-date step blocks Continue until answered and passes the value on; `submitLoanRequest` inserts it; LoanDetail renders Yes / No / Not recorded.

## Left to the builder
Exact wording and styling of the control (reuse existing radio/segmented styles in the checkout CSS), and the grant detail above.
