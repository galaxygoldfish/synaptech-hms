-- Loan extensions: shorten the re-ask cooldown from 15 minutes to 2.
--
-- The cooldown exists so a member can't loop request -> withdraw -> request
-- and send the admin team a `hardware-extension-requested` email (plus a new
-- agreement PDF) each time. Two minutes still caps that at ~30 an hour and
-- stops a scripted loop, while a member who withdraws to fix a wrong date can
-- ask again almost straight away; 15 minutes made that correction feel broken.
--
-- Only the interval changes. The function below is otherwise identical to the
-- one in 20261122000000_loan_extensions.sql, so the other checks (terms frozen
-- while pending, date bounds, agreement path pinned to the member's own
-- folder) are untouched. The refusal message is unchanged too: the app
-- matches it to show it to the member (EXTENSION_REFUSALS in memberLoans.ts).
--
-- Safe to re-run: it only replaces the function body; the trigger
-- on_loan_item_member_update_guard already points at it.

create or replace function public.guard_member_loan_item_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_return_columns text[] := array['return_requested_at', 'return_requested_by'];
  v_terms text[] := array[
    'extension_status', 'extension_return_date', 'extension_agreement_path',
    'extension_signature_name', 'extension_signature_date'
  ];
  v_asking boolean;
begin
  if auth.uid() is null or exists (select 1 from profiles where profiles.id = auth.uid() and profiles.role = 'admin') then
    return new;
  end if;

  v_asking := new.extension_status = 'pending' and old.extension_status is distinct from 'pending';

  if v_asking then
    if (to_jsonb(new) - v_return_columns - v_terms) is distinct from (to_jsonb(old) - v_return_columns - v_terms) then
      raise exception 'A member may only request a return or an extension, not edit the loan';
    end if;
    if old.extension_requested_at is not null and old.extension_requested_at > now() - interval '2 minutes' then
      raise exception 'Please wait a few minutes before asking for another extension';
    end if;
    if new.extension_return_date is null
       or new.extension_return_date <= greatest(old.return_date, current_date)
       or new.extension_return_date > current_date + 140 then
      raise exception 'That return date cannot be used for an extension';
    end if;
    if new.extension_agreement_path is null or new.extension_signature_name is null or new.extension_signature_date is null then
      raise exception 'An extension needs a newly signed agreement';
    end if;
    -- The agreement must be the member's own, for this loan and this item,
    -- named the way requestExtension names it. Otherwise a member could point
    -- the request at someone else's agreement and have an admin's approval
    -- stamp it and attach it to this loan.
    if new.extension_agreement_path !~ (
         '^' || auth.uid()::text || '/' || old.loan_request_id::text || '/'
         || old.equipment_id::text || '-extension-[0-9]+\.pdf$'
       ) then
      raise exception 'An extension agreement must be stored with the loan it extends';
    end if;
    return new;
  end if;

  if old.extension_status = 'pending' and new.extension_status = 'withdrawn' then
    if (to_jsonb(new) - 'extension_status') is distinct from (to_jsonb(old) - 'extension_status') then
      raise exception 'Withdrawing an extension changes nothing else';
    end if;
    return new;
  end if;

  if old.extension_status is distinct from new.extension_status then
    raise exception 'A member may only request or withdraw an extension';
  end if;

  if (to_jsonb(new) - v_return_columns) is distinct from (to_jsonb(old) - v_return_columns) then
    raise exception 'A member may only request a return or an extension, not edit the loan';
  end if;

  return new;
end;
$$;
