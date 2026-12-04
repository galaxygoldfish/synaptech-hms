-- "Is this loan for a project group?", asked of the member at checkout.
--
-- One answer per checkout (the add-ons share the primary item's purpose), so
-- it lives on loan_requests. Null means not recorded: requests made before
-- this existed, and checkouts with no hardware, where the question isn't asked.
--
-- Nothing else is needed: authenticated already has table-level
-- select/insert/update on loan_requests, members can't edit a request after
-- submitting it (20260925000000_member_loan_actions.sql), and the audit
-- triggers are unchanged. Safe to re-run.

alter table public.loan_requests
  add column if not exists for_project_group boolean;

comment on column public.loan_requests.for_project_group is
  'Member''s answer to "Is this loan for a project group?". Null = not recorded.';
