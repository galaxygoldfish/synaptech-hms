# AGENTS.md

Working notes for anyone (human or AI agent) changing this codebase: how it is laid out, how it is deployed, how the database and background jobs behave, and the reasoning behind decisions that are not obvious from the code. For a short overview of the project, see [README.md](README.md).

## Conventions

- **No server of our own.** The app is a Vite + React SPA that talks straight to Supabase (PostgREST, Auth, Storage) from the browser. Anything needing a secret runs in a Supabase Edge Function or a Postgres trigger, never in the client.
- **Data access lives in `src/lib/`** (`inventory.ts`, `loanRequests.ts`, `memberLoans.ts`, `inventoryAudit.ts`, …). Components call these rather than querying Supabase directly. Queries are plain selects zipped client-side rather than PostgREST embedded selects, to sidestep schema-cache fragility — run independent ones with `Promise.all` rather than awaiting each in turn, since every sequential query is a full network round trip.
- **Reads are always fresh; screens never show a skeleton for data they've already seen.** [`src/lib/queryCache.ts`](src/lib/queryCache.ts) does three jobs, and components never touch it directly:
  - *Last value.* List fetches (`fetchAllLoanRequestItems`, `listEquipment`, `fetchAllProfiles`, `fetchEmailTemplates`, `fetchEmailLog`, `fetchAuditLog`, `fetchInventoryAudits`, `fetchEquipmentAvailability`, `fetchAvailability`, `fetchMemberLoans`, …) always hit the network, but remember what they returned. Each has a `peek…` partner that returns that copy synchronously, which the screen uses as its initial state — so coming back to a list paints it on the first render, and the fresh fetch replaces it a moment later. Display only: anything that *decides* on the data (Home's overdue block on checkout — see `useMemberLoans`'s `isFresh`; the checkout confirm step's "out of stock") waits for the fresh copy. A request already in flight is shared rather than repeated (React runs effects twice in development), and display screens reuse a copy fetched in the last few seconds (`DISPLAY_REUSE_MS`) so bouncing between screens doesn't re-read whole tables; screens that decide from the data pass `{ fresh: true }` (`fetchAllLoanRequestItems` on the check-out/return screens, `fetchEquipmentAvailability` when starting a checkout) and never reuse one.
  - *Stash.* Starting a checkout from the catalog (`useStartCheckout`) fetches the item's add-ons and fresh stock before leaving the list, then either skips the add-on step or opens it already drawn — the confirm step reads that data with `readStash` (readable for 10 seconds). It goes through `usePrefetchNavigate` ([`src/lib/usePrefetchNavigate.ts`](src/lib/usePrefetchNavigate.ts)), which also ignores a second tap and won't navigate if the member has left meanwhile. Other detail screens simply load on open.
  - *Invalidation.* The lib function that *writes* rows calls `invalidate(CACHE_KEYS.…)` for the area it changed, which drops the last value and any stash under that prefix — a write means the old copy is wrong, so it must not be painted even briefly. `AuthContext` clears everything on sign-out or a change of user. If you add a write, invalidate its area; if you add a list screen, follow the same peek pattern rather than showing a skeleton on every visit.
- **The database write is the last word on conflicts.** `handOffLoanRequestItem` and `markLoanRequestItemReturned` make their updates conditional (compare-and-set on the item's agreement path; `returned_at is null`) and throw `LoanConflictError` with an admin-readable message when another admin got there first. Don't rely on a screen's copy of the data to prevent a double hand-off or return.
- **Security is enforced in the database.** Row-level security decides who can read or write what; the UI only hides things. When adding a table, add its RLS policies *and* its table-level grants (see the equipment grants migration for why a policy alone is not enough). Admin policies should use `public.is_admin()`, not an inline subquery on `profiles`.
- **Migrations are applied by hand** in the Supabase SQL editor, in filename order. Keep them idempotent, and keep every migration's version prefix unique.
- **Types:** `src/types.ts` and `src/types/` both exist — Supabase row types alongside dashboard/API-shaped ones.
- **Styling:** CSS Modules next to each component; a few shared global classes and design tokens (`--blue-bg`, `--green-fg`, …) live in `src/styles.css`. Layouts are responsive, with phone breakpoints at 640px and 480px (and 800px on the member home page).
- **Dialogs** use [`ModalDialog`](src/components/ModalDialog.tsx) for the box inside each modal's overlay: it supplies `role="dialog"`, moves focus in and back out, keeps Tab inside, and calls `onClose` on Escape (pass `undefined` while the dialog is busy, and do the same for the overlay's click). Don't hand-roll `role="dialog"` on a div.
- **Page titles** come from `ROUTE_TITLES` in [`src/router.tsx`](src/router.tsx). A new route needs an entry there; `router.test.tsx` fails if one is missing.
- **Tests:** Vitest + React Testing Library in `src/test/`. Run `npm run test:run` and `npm run build` (which type-checks) before pushing.

## Project structure

- `src/pages/` — top-level routed pages (welcome, profile setup, admin home, member home, and one thin page per flow)
- `src/components/` — page-specific components, grouped as `admin-dashboard/` and `user-dashboard/`; shared pieces (`BrandWordmark`, `ProfileModal`, `InfoTooltip`) sit at the top level
- `src/context/` — `AuthContext`, the single source of auth/session/profile state
- `src/router.tsx` — routes and guards (`PublicRoute`, `SetupRoute`, `PrivateRoute`, `AdminRoute`)
- `src/lib/` — Supabase client, data access and pure helpers (loan bucketing, serial normalisation, label PDFs, Code 128)
- `src/hooks/` — shared hooks such as `useBarcodeScanner`
- `src/test/` — Vitest suite
- `supabase/migrations/` — SQL migrations; `supabase/functions/` — Edge Functions (`send-email`, `send-scheduled-reminders`)

## Deployment

The web app deploys to Cloudflare as a **Worker serving static assets** — not a Pages
project, which is what the dashboard creates for a repository import now. The deploy
command is `npx wrangler deploy` and the settings live in
[`wrangler.jsonc`](wrangler.jsonc), committed so that every deploy is identical and the
non-interactive build never hits Wrangler's setup prompt.

| Setting | Value |
| --- | --- |
| Build command | `npm run build` |
| Output directory | `dist` |
| Deploy command | `npx wrangler deploy` |
| Environment variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` |

Client-side routing is handled by `assets.not_found_handling:
"single-page-application"` in that config: a request for `/adminHome/loans/123` has no
file behind it, so the asset layer serves `index.html` with a 200 and React Router
resolves it. **Do not add a `public/_redirects`** with the usual `/* /index.html 200`
rule — Workers Assets rejects it as an infinite loop, because it already rewrites
`/index.html` to `/` and the rule would match its own output. That failure happens at
deploy time, after a successful build.

[`public/_headers`](public/_headers) marks everything under `/assets/` as
`immutable` for a year — Vite content-hashes those filenames, so a URL never changes
meaning. Workers Assets honours `_headers` (it's only `_redirects` that's a problem,
above). `index.html` is left out so a deploy is picked up on the next load.

Bundle size: `jspdf`, `html2canvas` and `pdf-lib` are `import()`ed inside the functions
that use them (`src/lib/labelPdf.ts`, `loanAgreementPdf.ts`, `loanAgreementApproval.ts`),
and the label, agreement, audit-log, inventory-audit and email-template pages are
`React.lazy` routes in `src/router.tsx`. Keep new heavy dependencies behind a dynamic
import the same way rather than importing them at module top level, and have the
screen that needs one preload it on mount (see `preloadLabelPdfLibs` and friends) so
the download isn't waiting behind a button press.

Split chunks have a deploy-time consequence: a deploy removes the previous build's
chunks, so a tab opened before it can ask for a file that no longer exists (the SPA
fallback answers with `index.html`, which fails to import). `src/main.tsx` handles
Vite's `vite:preloadError` by reloading once, which keeps the URL and route state; a
second failure within 10s falls through to `ErrorBoundary` rather than looping.

[`.nvmrc`](.nvmrc) pins the build image's Node. The toolchain (Vite 8, TypeScript 6)
needs a recent version, and the error from an old one doesn't obviously point at Node.

Because the env vars are `VITE_`-prefixed they are read at **build** time, not run time:
changing one in the Cloudflare dashboard does nothing until the next deploy.

Two things live outside this repo and are easy to miss:

- **DNS** — the Worker answers on `<name>.<subdomain>.workers.dev` immediately, which is
  enough to test. For `hardware.synaptechuw.org`, add it as a custom domain on the
  Worker; with the zone already on Cloudflare the DNS record is created for you.
- **Supabase Auth → URL Configuration** — Site URL and Redirect URLs must list whichever
  origin is actually being used, including the `workers.dev` one while testing. Google
  sign-in otherwise completes and bounces the user somewhere else. The Google Cloud
  console callback is unaffected: it points at Supabase's `/auth/v1/callback`, not at
  this app.

Run any unapplied [migrations](supabase/migrations) before the first deploy — the app
reads columns that only exist once they have.

## Database

Auth and profile data live in `profiles`, keyed by `auth.uid()`, with `role` (`'member'` | `'admin'`) enforced server-side (a trigger forces new rows to `'member'`; only a service-role change can promote a user to admin). Hardware tracking lives in three related tables:

- `equipment` — a catalog entry: `name`, `description`, `image_url`, `product_type` (`'hardware'` | `'consumable'`), `category` (`'recording'` | `'modulation'` | `'tools'` | `'peripherals'` | `'computing'` | `'virtual_reality'`, required for hardware, `null` for consumables since "consumable" is already their category), `replacement_value`, `quantity_total`, `documentation_url`
- `equipment_units` — a physical, serialized unit of a `'hardware'` `equipment` entry (`equipment_id`, unique `serial_number`); consumables aren't individually serialized, so `quantity_total` on `equipment` is their stock count
- `equipment_addons` — links an `equipment` row to another *existing* `equipment` row that acts as its optional or required add-on at checkout (`equipment_id`, `addon_equipment_id`, `addon_type`). No new equipment is created by a link — the admin "add a new item" flow's Optional/Required add-on toggles open a searchable picker over the existing catalog to create these links.

Checkout submissions live in three more tables:

- `loan_requests` — one row per checkout submission: `user_id`, `status` (`'pending'` | `'approved'` | `'denied'` | `'cancelled'`, defaults to `'pending'` until an admin reviews it or the member calls it off), `requested_at`, and `reviewed_at`/`reviewed_by`/`review_note` once reviewed
- `loan_request_items` — one row per `equipment` item bundled into a request (the primary item plus any optional/required add-ons — `item_role`), each with its own `equipment_unit_id` (the serial offered at submission), `return_date` (hardware only), and `signed_agreement_path`
- `loan_request_availability` — one row per hour the member marked free in the 14-day pickup availability grid (`available_date`, `available_hour`)

Inventory audits live in two more:

- `inventory_audits` — one row per completed audit: who ran it, when, an optional note, and the counts it found
- `inventory_audit_entries` — one row per unit the audit accounted for, plus one per unrecognised barcode, each with its `status` and a copy of the serial number, product name and borrower's name as they read at the time

Both are append-only and admin-readable, written only by the `record_inventory_audit` function — see [Inventory audits](#inventory-audits).

These model the request phase the checkout flow captures (submit → admin approves/denies, or the member cancels while it's still pending) plus the hand-back at the end of it: `loan_request_items.returned_at`/`returned_by` record that a physical item came back, per item rather than per request, since a request can bundle several items with their own return dates. A member can also flag that they want to give an item back before an admin has checked it in — `return_requested_at`/`return_requested_by` on the same table, set by the member-facing return flow (see [Member-initiated cancel and return request](#member-initiated-cancel-and-return-request) below). A request's status stays `'approved'` throughout — "is it back?" is answered by `returned_at`, not by the parent's status — and `bucketForLoanItem` in [`src/lib/loanRequests.ts`](src/lib/loanRequests.ts) is the single place that turns those fields into the Active / Overdue / Requests / Returns / Returned states the list, the detail screen and the dashboard stat cards all read. The return columns and their triggers are in [`supabase/migrations/20260922000000_loan_item_return.sql`](supabase/migrations/20260922000000_loan_item_return.sql); cancellation and the return-request columns are in [`supabase/migrations/20260925000000_member_loan_actions.sql`](supabase/migrations/20260925000000_member_loan_actions.sql).

Product photos are uploaded to a public `equipment-images` Storage bucket; signed loan agreement PDFs go to a private `loan-agreements` bucket, one object per item at `${user_id}/${loan_request_id}/${equipment_id}.pdf`, readable by its owner and by admins. Hand-off adds a second object rather than overwriting the first: `stampApprovedAgreement` in [`src/lib/loanAgreementApproval.ts`](src/lib/loanAgreementApproval.ts) appends a Certificate of Approval page and uploads it alongside the original at the same path with `-approved.pdf` in place of `.pdf`, then `loan_request_items.signed_agreement_path` is repointed at that new object — so what the member actually signed stays retrievable even after an admin has stamped it.

The `email_log` columns recording the message body and archive CC are added by [`supabase/migrations/20260916010000_email_log_detail.sql`](supabase/migrations/20260916010000_email_log_detail.sql) — run it before deploying the functions, or sends will fail to log.

Every change to those tables is recorded in `audit_log` — see [App audit log](#app-audit-log) below.

Profile setup (`/setup`) won't submit until the member ticks agreement to the Synaptech HMS Privacy Policy; it and the Hardware Checkout & Usage Policy are Google Docs linked from that page (URLs at the top of [`ProfileSetupPage.tsx`](src/pages/ProfileSetupPage.tsx)), so officers can edit them without a deploy. The agreement itself is **not stored** — `profiles` has no consent column — and members who set up a profile before the checkbox existed were never shown it.

A member's home address is masked behind a **Reveal** control on the admin "Member details" screen. It isn't removed, because it's printed on the loan agreement each member signs and is what the club has to go on when hardware doesn't come back — the point is that opening someone's profile to check their Discord handle shouldn't also put their home address on screen. The signed agreement PDF still carries it in full.

Row-level security restricts each table to the rows a user is allowed to see/edit (e.g. members can only read/create their own `loan_requests` and can't edit them after submitting; only admins can review a request or edit `equipment`, `equipment_units`, and `equipment_addons`; only the profile owner can read/write their own `profiles` row, and then only the columns granted in [`20261104000000_profiles_column_grants.sql`](supabase/migrations/20261104000000_profiles_column_grants.sql) — see [Project groups → Security](#security)).

The `equipment`/`equipment_units` columns and the `equipment_addons` table, RLS policies, and storage bucket/policies are defined in [`supabase/migrations/20260817000000_equipment_inventory.sql`](supabase/migrations/20260817000000_equipment_inventory.sql) — written defensively (`if not exists` throughout) since this repo has no prior migration history to confirm the exact shape already live in Supabase. The `category` column was added afterward in [`supabase/migrations/20260817010000_equipment_category.sql`](supabase/migrations/20260817010000_equipment_category.sql), and the table-level grants (RLS policies alone aren't sufficient — see that migration's comment) in [`supabase/migrations/20260817020000_equipment_grants.sql`](supabase/migrations/20260817020000_equipment_grants.sql). The `loan_requests`/`loan_request_items`/`loan_request_availability` tables, their RLS policies and grants, and the `loan-agreements` bucket are defined in [`supabase/migrations/20260817030000_loan_requests.sql`](supabase/migrations/20260817030000_loan_requests.sql). Run all four via the Supabase SQL editor or CLI against your project, in order. Admin visibility over `profiles` (the "View registered members" and "Member details" screens) comes from [`supabase/migrations/20260916000000_profiles_admin_visibility_fix.sql`](supabase/migrations/20260916000000_profiles_admin_visibility_fix.sql), which supersedes the read/update policies in `20260817040000`/`20260817050000` — those were written as a policy on `profiles` that selects from `profiles`, which Postgres rejects as infinite recursion. Run it too; without it an admin sees only their own row.

## Automated emails

Every automated email is CC'd to an archive address (`synaptechuw@gmail.com` by default) so the club keeps a copy outside the app. Override it per environment with the `EMAIL_ARCHIVE_CC` secret, or set that secret to an empty string to switch the archive copy off. The CC is skipped when the archive address is already the recipient, so it never double-delivers.

The admin "Sent email log" screen (`/adminHome/emails/log`) lists every send — status, template, recipient, CC and timestamp — and opens each row to show the subject, the rendered body exactly as sent, and the provider's error for failures. Failures are logged as well as successes, which is usually what you need to debug one.

The admin "Manage user-facing emails" / "Manage admin-facing emails" screens edit rows in `email_templates` (`key`, `category`, `subject`, `body` — the same text/chip segment array the editor UI builds, `dynamic_fields`, `enabled`). Every send is logged to `email_log`. Both tables, the reminder-tracking columns added to `loan_request_items`, and the Postgres triggers described below are defined in [`supabase/migrations/20260906000000_email_templates.sql`](supabase/migrations/20260906000000_email_templates.sql).

This app has no server of its own — it's Vite + React talking directly to Supabase from the browser — so actually sending an email (which needs a provider API key that can never reach the browser) happens in two Supabase Edge Functions under `supabase/functions/`:

- **`send-email`** — takes `{ event, recordId }`, resolves it to the right template(s)/recipient(s)/dynamic fields, renders, sends via [Resend](https://resend.com), and logs the result. Invoked by Postgres triggers (via `pg_net`) on `profiles` (created, role changed to admin), `loan_request_items` (primary item requested), `loan_requests` (status → `approved`, which this app treats as the handoff event — see that migration's comments), and `equipment` (created/updated). Deployed with JWT verification off and its own `auth: 'secret'` check (via [`@supabase/server`](https://supabase.com/docs/guides/functions/auth)) instead, since its caller — Postgres's `pg_net` — presents a project secret key on `apikey`, not a user JWT.
- **`send-scheduled-reminders`** — runs once a day, computed rather than triggered: finds approved loans due in exactly 7 days, due today, or overdue, and sends `return-reminder-*`/`hardware-item-overdue`. Idempotent via the `reminder_*_sent_at` columns on `loan_request_items`. Still deployed with the platform's default JWT verification — nothing has been wired up yet to call it, so its auth story is revisited once it's actually scheduled.

`successful-return-confirmation` and `hardware-returned` fire on `loan_item.returned`, which the trigger in [`supabase/migrations/20260922000000_loan_item_return.sql`](supabase/migrations/20260922000000_loan_item_return.sql) raises when an admin records a hand-back — redeploy `send-email` after applying that migration, or the event arrives at a function that doesn't know the case and is ignored.

`hardware-return-requested` is still dormant, but not for lack of a flow: members can raise a return request from "My hardware loans" (see [Member-initiated cancel and return request](#member-initiated-cancel-and-return-request)) and it's fully wired into the admin list, the loan detail screen and the audit log. Nothing in `send-email`/`notify_email_event` listens for it, though — the `loan_item.return_requested` event only reaches `audit_log`, so raising a return request never sends an email. Wire it up if that's wanted. (`checkout-request-approval` was in a similar spot — no separate approval step for it to fire on — until it was removed entirely.)

### One-time setup

1. Install the Supabase CLI and link this repo to your project (`supabase login`, `supabase link`).
2. Get a [Resend](https://resend.com) API key, then set the Edge Functions' secret:
   ```bash
   supabase secrets set RESEND_API_KEY=re_...
   ```
   Without a verified sending domain, Resend's shared `onboarding@resend.dev` sender only delivers to the Resend account's own email — fine for testing, not for real members. Once you verify a domain, also set `EMAIL_FROM_ADDRESS` (e.g. `Synaptech Hardware <hardware@your-domain.org>`).

   The archive CC defaults to `synaptechuw@gmail.com` with no configuration. To change or disable it:
   ```bash
   supabase secrets set EMAIL_ARCHIVE_CC=someone-else@example.org   # or "" to disable
   ```
   Note the sandbox restriction applies to the CC too: until a domain is verified, Resend will reject a send whose CC isn't the Resend account's own address.
3. Deploy `send-email` with JWT verification off (see above for why):
   ```bash
   supabase functions deploy send-email --no-verify-jwt
   ```
   `send-scheduled-reminders` isn't triggered by anything yet (step 5 below), so it stays on the default `supabase functions deploy send-scheduled-reminders` for now.
4. Run [`supabase/migrations/20260906000000_email_templates.sql`](supabase/migrations/20260906000000_email_templates.sql), [`supabase/migrations/20260916010000_email_log_detail.sql`](supabase/migrations/20260916010000_email_log_detail.sql), and [`supabase/migrations/20260917000000_email_trigger_vault_secrets.sql`](supabase/migrations/20260917000000_email_trigger_vault_secrets.sql) (see that last one for why — in short, `alter database postgres set app.settings.*` needs a privilege the SQL editor's role doesn't have, so the trigger's config lives in [Supabase Vault](https://supabase.com/docs/guides/database/vault) instead) in the SQL editor, in order.
5. Point the trigger at your deployed function and give it a way to authenticate:
   ```sql
   select vault.create_secret(
     'https://<project-ref>.functions.supabase.co',
     'edge_functions_url'
   );
   select vault.create_secret(
     '<a secret key from Settings -> API Keys -> Publishable and secret API keys>',
     'service_role_key'
   );
   ```
   `vault.create_secret(secret, name, description)` — the secret value is the **first** argument, the name second; swapping them stores the name in plaintext and the function can never find its secret by name again. Until both secrets exist, `notify_email_event` silently no-ops — the migrations are harmless to have applied before finishing this step.

   Use a secret key here, not the legacy `service_role` key: it's revocable on its own, without regenerating the project's JWT secret (which would also invalidate the `anon` key the frontend uses). See [Migrating to publishable and secret API keys](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys) if your project only has legacy keys so far.
6. Schedule `send-scheduled-reminders` to run daily — via Supabase's Dashboard (Edge Functions → Cron) or `pg_cron` calling it through `pg_net`. Whichever you use, its auth needs the same treatment as `send-email` above (a secret key + `--no-verify-jwt`) unless the scheduling mechanism you pick already authenticates its own calls.

## Hardware loans

The admin "Hardware loans" list (`/adminHome/loans`) searches by item name, serial number or member, filters by state (All / Active / Overdue / Requests / Returned), and opens each row into a read-only loan detail screen at `/adminHome/loans/:id`: the hardware item and its serial, the member with their email and Discord handle, the signed agreement, and the loan's dates.

The detail screen deliberately has **no hand-off or return buttons**. Handing hardware out and taking it back are done from the admin home's **Check out hardware** (`/adminHome/checkout`) and **Return hardware** (`/adminHome/return`) flows, which find the loan by scanning the unit's barcode, typing its serial, or picking from the list of open loans. The detail screen keeps the space where those buttons were, and the per-loan hand-off routes (`/adminHome/loans/:id/hand-off` and `…/agreement`) still exist and share their screens with the checkout flow.

| State | What the detail screen shows |
| --- | --- |
| Checkout requested | The member's checkout availability, and their signed agreement |
| Active / Overdue | The signed agreement, the loan's dates and who checked it out |
| Return requested | The member's return availability, and their signed agreement |
| Returned | When it came back and who received it |
| Denied | The review note |

The hand-off is a two-step flow. Step 1 (`/adminHome/loans/:id/hand-off`) opens the camera and waits for the unit's barcode. Either way the result lands on the viewfinder — it blurs behind a green tick or a red cross — so the scan visibly registers rather than the screen just changing. A match holds the tick briefly and continues; a mismatch says why and resumes scanning, distinguishing a label from another unit ("Wrong serial number") from something that isn't club hardware at all ("Not recognised in inventory"). "Manually attest to serial number" is the way past it without a scan, behind a dialog that names the serial and asks the admin to own it. Step 2 is reached only with that verification in its route state — landing on it directly sends you back to step 1.

Scanning uses the browser's `BarcodeDetector` where it exists (Chromium only) and lazily loads a WebAssembly polyfill where it doesn't, which covers Safari, Firefox and every browser on iPhone. The `.wasm` is served from the app's own bundle rather than the package's default CDN, so a strict CSP or a blocked CDN doesn't break it.

For a scan to match, the printed label has to be readable in the first place. The barcode on `SerialBarcodeLabel` is drawn with the "Libre Barcode 128" webfont, which turns characters into bars and computes nothing else — a Code 128 symbol also needs a start character, a modulo-103 checksum and a stop character. [`src/lib/code128.ts`](src/lib/code128.ts) adds them; the human-readable line below the barcode still shows the plain serial. The font size is load-bearing too: the label's barcode box is 491px wide and clips, so the size is set to fit a full 16-character symbol with a quiet zone either side. Printed at 2.5in that gives an X-dimension of about 0.26mm, just above the practical Code 128 minimum — a longer serial format would need the font size reduced again, or a wider label.

Step 2 (`/adminHome/loans/:id/hand-off/agreement`, "Loan agreement sign off") is the admin counterpart to the member's "Sign the Hardware Loan Agreement" step: the same agreement, rendered from the same [`AgreementPreview`](src/components/user-dashboard/AgreementPreview.tsx) in `review` mode, so the admin can check the borrower signed it and that the serial number matches the hardware in their hands. Section 9 reads the borrower's stored signature and date back in the same two-column table the PDF prints them in, and section 10 — which the borrower leaves blank — is where the receiving Hardware Manager types the received date, time and their own name. Confirming calls `handOffLoanRequestItem` with **the typed name**, not the signed-in account's, since section 10 asks who physically handed the hardware over; the typed date and time become the date on the Certificate of Approval, while `reviewed_at` stays the real database timestamp.

Reading section 9 back needs the signature to exist. Until [`supabase/migrations/20260923000000_loan_item_signature.sql`](supabase/migrations/20260923000000_loan_item_signature.sql), the name and date the borrower typed went into the generated PDF and nowhere else; they're now stored on `loan_request_items` as `signature_name`/`signature_date`. Items submitted before that migration have a PDF but no stored values, and the screen shows "Not recorded" rather than deriving a plausible-looking signature from the profile.

`AgreementPreview` is styled to match the generated PDF: an 8.5x11 sheet in a viewer surround, with the Synaptech logo header, the same Bungee/Rubik type at the PDF's point sizes, the same navy and brand blue, the same `#D6E5F8` table fills and hairline borders, and the same 0.75in margins. Both units come from one custom property each (`--in`, `--pt`) derived from the page width, so changing `--doc-width` scales the whole document like a zoom level. Exact line-for-line parity isn't achievable — browsers break lines and kern differently from jsPDF — but every size, colour and margin is the value [`loanAgreementPdf.ts`](src/lib/loanAgreementPdf.ts) uses. Below ~52rem the sheet steps down and the viewer pans, which is what reading the PDF on a phone does too; the member's signing step renders from the same component, so both sides of the hand-off see the same document.

When a checkout bundles several items, each one is a loan in its own right — its own serial, return date and hand-off — so the "Also included in this request" list opens straight into them.

Recording a hand-off calls `handOffLoanRequestItem`: it stamps a Certificate of Approval onto the member's signed agreement and moves the request to `approved`. Recording a return calls `markLoanRequestItemReturned` (the **Return hardware** flow), which sets `loan_request_items.returned_at`, frees the unit for checkout, closes the loan and sends the member their return confirmation.

### Approving a request someone else made

An admin approving a member's request touches that member's signed agreement in the private `loan-agreements` bucket, their `loan_request_items` row and their `loan_requests` row. The member policies are scoped to the member's own rows and folder, so approval by a *different* admin depends entirely on the admin-only policies, written in terms of `public.is_admin()` in [`supabase/migrations/20260926020000_admin_approval_access.sql`](supabase/migrations/20260926020000_admin_approval_access.sql). If an admin can approve their own request but not anyone else's, that migration has not been applied.

### One unit, one borrower

A hardware unit is *held* from the moment it is attached to a request until it comes back: a `loan_request_items` row for the unit with `returned_at` null, whose request is `pending` or `approved`. A denied or cancelled request releases its units. Members can't read each other's requests, so the question "which units are free?" is answered in the database — `available_equipment_units(equipment_id)` and `equipment_availability()` — and a trigger on `loan_request_items` refuses to attach a held unit, which also settles two members submitting at the same instant ([`supabase/migrations/20260926010000_unit_reservation.sql`](supabase/migrations/20260926010000_unit_reservation.sql)).

The member checkout flow picks the first free unit when the agreement is signed, so the signed PDF names it, and carries that unit through to submission. If none is free the flow stops with a message; if someone else takes it in between, submission fails with `UnitUnavailableError` and the member restarts. The "N available" counts members see are free units, not units owned.

### Member home: My hardware

The member home page lists the hardware the member currently has out (`activeHardwareLoans` in [`src/lib/memberLoans.ts`](src/lib/memberLoans.ts), read through `useMemberLoans`), one card each: grey normally, yellow when due within 7 days, and red on or after the due date (`homeLoanTone`). Note this is stricter than the loans list, which only calls a loan overdue once the date has passed. Any red card disables the **Check out hardware** button until that hardware is back.

### Member-initiated cancel and return request

Two things a member can do to their own loan from "My hardware loans" without an admin acting first, added in [`supabase/migrations/20260925000000_member_loan_actions.sql`](supabase/migrations/20260925000000_member_loan_actions.sql) and [`supabase/migrations/20260926000000_return_availability.sql`](supabase/migrations/20260926000000_return_availability.sql):

- **Cancel a pending checkout request** — `cancelLoanRequest` in [`src/lib/memberLoans.ts`](src/lib/memberLoans.ts) moves `loan_requests.status` from `'pending'` to `'cancelled'`, a fourth status alongside `'denied'`. RLS only allows this transition from `'pending'` on the member's own row, so hardware already handed off can't be "cancelled" — that's a return instead. Cancelling releases the unit the same way a denial does (see [One unit, one borrower](#one-unit-one-borrower)).
- **Request a return** — `requestReturn`/`cancelReturnRequest` in [`src/lib/availability.ts`](src/lib/availability.ts), used by [`ReturnAvailability.tsx`](src/components/user-dashboard/ReturnAvailability.tsx), set/clear `loan_request_items.return_requested_at`/`return_requested_by`. It reuses `loan_request_availability` rather than a new table: that table now has a `kind` column (`'checkout'` | `'return'`), where a checkout row points at the whole `loan_request` (everyone in the submission is collected together) and a return row points at a single `loan_request_item` (items in one submission can be given back separately).

Both surface immediately through `bucketForLoanItem`: a cancelled request drops out of every list (same as denied), and a return request moves the item into the `'returns'` bucket — the admin "Hardware loans" list, the loan detail screen's **Return requested** row, and the member's **Processing return request** badge all read the same field.

`bucketForLoanItem` returns `null` for both cancelled and denied requests; the admin loan detail screen ([`LoanDetail.tsx`](src/components/admin-dashboard/LoanDetail.tsx)) tells them apart by `status` and labels each one correctly, showing who cancelled and why when it was an admin.

### Admin cancel, unit hold and unit switch

Three things an admin can do to a request or a unit before anything is handed over. Each has its own migration, and in each the database stamps who and when and refuses the change if it no longer makes sense — the app's own checks are only there to give a readable message first.

- **Cancel a pending request, with a reason** — `cancelLoanRequestAsAdmin` in [`src/lib/loanRequests.ts`](src/lib/loanRequests.ts), from the loan detail screen. It's the same `'pending'` → `'cancelled'` transition a member makes, compare-and-set on `'pending'`, plus `loan_requests.cancelled_at`/`cancelled_by`/`cancellation_reason`. The reason is required in the UI (500 characters, enforced client-side only) because the member is emailed it: `checkout-request-cancellation`, sent by the `loan_request.cancelled` event only when the canceller isn't the member. [`20261002000000_admin_loan_cancellation.sql`](supabase/migrations/20261002000000_admin_loan_cancellation.sql); redeploy `send-email` after applying it.
- **Put a unit on hold** — `setEquipmentUnitOnHold` in [`src/lib/inventory.ts`](src/lib/inventory.ts), from the item's units table. Sets `equipment_units.on_hold_at`/`on_hold_by`, which takes the unit out of `available_equipment_units`, `equipment_availability` and the reservation guard, so members can neither see nor request it. Only a free unit can be held — a unit on a live request belongs to that request, and the way to stop it going out is to cancel the request. [`20261002010000_unit_hold.sql`](supabase/migrations/20261002010000_unit_hold.sql).
- **Switch the unit on a pending request** — `switchLoanItemUnit` in [`src/lib/loanRequests.ts`](src/lib/loanRequests.ts), from the loan detail screen. Points the item at another free unit of the same product and writes the new serial into section 2 of the member's signed agreement (`restampAgreementSerial` in [`loanAgreementApproval.ts`](src/lib/loanAgreementApproval.ts)). Like the hand-off stamp, the rewritten copy is a new object (`…-unit-<serial>.pdf`) and the agreement as signed stays in the bucket. The new copy is uploaded before the item is repointed, so a failed switch can leave an unused PDF behind but never an item without its agreement. [`20261005000000_loan_item_unit_switch.sql`](supabase/migrations/20261005000000_loan_item_unit_switch.sql) adds the database guard (only while `'pending'`, only to the same product) and the readable audit entry; without it a switch still works but is fenced by the app alone.

### Loan extensions

Return dates are capped at the end of the quarter (`getQuarterEndDate` in [`src/lib/quarters.ts`](src/lib/quarters.ts): Dec 15, Mar 20, Jun 10, Aug 20). An extension is how a member keeps hardware over the break into the next quarter instead of returning it and checking it out again.

- **Window.** From 14 days before the quarter end up to and including the quarter end (`extensionWindow`). The new date can be any day up to the *next* quarter's end. One extension per window (a loan already due after this quarter's end can't be extended again until the next window); repeat extensions in later windows are fine. Overdue loans can be extended; a loan with a return request can't. `canExtend` in [`src/lib/memberLoans.ts`](src/lib/memberLoans.ts) is the rule.
- **Member side.** "Extend loan" on the member's loan detail opens `/home/loans/:id/extend` ([`ExtendLoan.tsx`](src/components/user-dashboard/ExtendLoan.tsx)): pick the date, re-sign the same agreement (`AgreementPreview` + `buildLoanAgreementPdf`, only the return date differs). `requestExtension` uploads the PDF to `${user_id}/${loan_request_id}/${equipment_id}-extension-<ms>.pdf` *first*, then sets `extension_status = 'pending'`. A pending request can be withdrawn.
- **Admin side.** A pending extension is a **flag, not a bucket**: `bucketForLoanItem` is unchanged, so the loan stays Active/Overdue for the return flow, the scan matching, the counts and the check-out pick list. `hasPendingExtension` puts it under the "Requests" filter and shows an "Extension requested" card on the loan detail with **Approve extension** (one click, no scan — `approveExtension` fills in section 10 of the re-signed agreement with the signed-in admin's name and repoints `signed_agreement_path`) and **Deny extension** (required reason, emailed; the cancel dialog reused).
- **The group rule isn't enforced.** "Extensions are only for loans for project groups." (`EXTENSION_GROUP_NOTICE`) is shown to both sides, and the admin's "Extension requested" card now shows the member's checkout answer ("Project group loan", see below) next to it, but nothing checks it; admins decide.

### Loan for a project group

At checkout the member answers "Is this loan for a project group?" (Yes / No, required, no default) on the return-date step. It is one answer per checkout, not per item, stored as `loan_requests.for_project_group` ([`20261203010000_loan_request_project_group.sql`](supabase/migrations/20261203010000_loan_request_project_group.sql)). The answer travels in route state (return-date → sign-agreement → availability; each step's `readCheckoutState` copies fields by name, so a new field has to be added to all three) and `submitLoanRequest` inserts it with the request. A checkout with no hardware isn't asked. Null means not recorded: loans from before the question, and those checkouts. `projectGroupLabel` in [`src/lib/loanRequests.ts`](src/lib/loanRequests.ts) turns it into Yes / No / Not recorded for the admin loan detail (and its extension card) and the member's loan view. It is information only: no email, list filter or audit change reads it, and the migration is applied by hand in the SQL editor.
- **Database** ([`20261122000000_loan_extensions.sql`](supabase/migrations/20261122000000_loan_extensions.sql)). Columns on `loan_request_items` (`extension_status` and friends), nothing cleared on a decision so `send-email` can quote both dates. The member guard only accepts the terms in the update that asks (frozen while pending), checks the agreement path is the member's own for that item, refuses a date not after today and the current due date or more than 140 days out, and refuses a re-ask within 2 minutes ([`20261203000000_extension_cooldown.sql`](supabase/migrations/20261203000000_extension_cooldown.sql); it was 15 at first, which made withdrawing to fix a date feel broken). `stamp_loan_item_extension` records who/when and, on approval, moves `return_date`, copies the signature and resets the `reminder_*_sent_at` columns so the new date gets reminders. Audit entries `loan_item.extension_*`; emails `hardware-extension-requested` (admins), `loan-extension-approved` and `loan-extension-denied` (member). Apply it, then redeploy `send-email`.

## Project groups

Admins see every **project group** a member is in, each with its **group size**, on "View registered members" (one line per group, size first: `5 · Mind Games`, `4 · Stress Test Gaming`, or `1 · None`) and "Member details". Members see neither: no member screen reads them.

The source of truth is the club Drive. The shared groups folder holds one subfolder per project, and somewhere in each (up to three folders deep) is a Google Sheet with a members table: one of its tabs has an email column. The [`sync-member-groups`](supabase/functions/sync-member-groups/index.ts) Edge Function walks the folder (following shortcuts), reads every sheet, looks every profile's `uw_email` up in them, and writes `profiles.project_groups`: a JSON list of `{ name, size }`, largest group first, `[]` for none ([`20261113000000_member_groups_list.sql`](supabase/migrations/20261113000000_member_groups_list.sql) replaced the original single `project_group`/`project_group_size` pair). It runs when an admin presses **Sync groups** on the members list, and nightly at 09:15 UTC from `pg_cron` (`trigger_member_group_sync()` in [`20261104010000_member_groups.sql`](supabase/migrations/20261104010000_member_groups.sql)). Every attempt is recorded in `member_group_sync_runs` (admin-readable, kept 90 days), which is where the screen's "Groups last synced …" line and its warnings come from.

How a sheet is read ([`_shared/memberGroups.ts`](supabase/functions/_shared/memberGroups.ts), pure and unit-tested):

- The **email column** is found by its header if one of the top 10 rows has a cell saying "email" ("Email", "E-mail", "UW Email", …). Otherwise it's the column holding the most `@uw.edu` addresses, whatever its header says.
- Under an email header, the table ends at the first **fully blank row**. A row with other data but no email is skipped, not treated as the end.
- Tab names aren't standardised yet, so every tab is searched: tabs whose name contains "member" first, then the rest, each in sheet order. The first with emails wins. Once they are, set `GROUP_SHEET_TAB` and only that tab is read.
- The **group name** is the project's folder name (`groupNameFor`). A sheet sitting loose in the groups folder is a group of its own, named by its title. If the name moves into a cell, that function is the one place to change.
- Numbered folders in the groups folder ("0. Project Example", "1. Project Information Documents", "2. Standup Templates") are housekeeping, not projects, and are skipped (`isProjectFolder`).
- A project folder usually holds other sheets too. If any is titled **"Project Members …"**, only those are read (`rosterCandidates`), so a stray "NEW Member Sheet" is ignored. Otherwise every sheet is read, and if several have emails, a title containing "member", "roster" or "team" wins, then the most emails (`pickRosterSheet`), and the run warns which one it used.
- **Excel files** aren't read. A project whose only list is an `.xlsx` gets a warning saying so (File → Save as Google Sheets fixes it).
- The **size** is the number of distinct emails on the members sheet, including people who haven't signed up to HMS.
- A member on **several projects' sheets** is in all of those groups, listed largest first (ties by name). That's normal, not a warning.

A run that can't reach Google, finds no sheets, or finds no readable members table changes nothing, so a revoked share or a wrong folder id never resets everyone to "None". Only profiles whose values actually change are written, so the App audit log gets one `member.group_changed` entry per real move rather than one per member per night.

### Security

What stops each part of this from being misused, and where it's enforced:

- **Members can't set their own group.** [`20261104000000_profiles_column_grants.sql`](supabase/migrations/20261104000000_profiles_column_grants.sql) replaced `authenticated`'s table-wide insert/update on `profiles` with column-level grants:
  - *insert*: the fields profile setup sends;
  - *update*: the personal fields, plus `role` for admins (still refused for non-admins by `guard_profile_role_change` in `20261031000000_profile_role_guard.sql`).

  `project_groups` has no grant, so only the service role (the sync function) can write them. A column added to `profiles` later is the same: no client write access unless a migration grants it.
- **Members can't claim someone else's group.** Matching is on `profiles.uw_email`, so that column has to be trustworthy:
  - A `before insert` trigger (`pin_profile_uw_email`) overwrites it with the verified sign-in address from `auth.users`.
  - It isn't in the update grant, so a signed-in user can't change it afterwards.
  - The same migration backfills existing rows to their sign-in address once. Any row that changes shows in the App audit log as a **System** profile update. That's normally none, since setup pre-fills and locks the field.
- **Only admins can run a sync.** The function is deployed with `--no-verify-jwt`, so its own check is the only gate. `withSupabase({ auth: ['user', 'secret'] })` rejects any request that isn't a valid user JWT or the project secret key, and the user path then requires `profiles.role = 'admin'`. `trigger_member_group_sync()` (the cron entry point) is revoked from `anon`/`authenticated`, so it can't be called through the API.
- **Runs can't pile up.** A partial unique index allows one unfinished `member_group_sync_runs` row at a time. A second caller (a double click, or the button during the nightly run) gets a 409. A run left unfinished for 10 minutes is closed out as failed so it can't block later ones.
- **Sync history is admin-only.** `member_group_sync_runs` has RLS on, with an admin-only `select` policy via `is_admin()`, select-only for `authenticated`, and no access for `anon`. Only the service role writes it.
- **Google access is read-only and narrow.** The service account holds Viewer on the groups folder and nothing else. The function requests only `drive.metadata.readonly` and `spreadsheets.readonly`.
- **Nothing sensitive leaks.** Google errors are reduced to "Google … failed (HTTP n)" before being stored or returned; response bodies, the token and the key never reach the database or the browser. Only the group name and count are stored, not the sheets' email lists. No member data is sent to Google: the sheets are read and matched inside the function.
- **Failures change nothing.** A Google outage, an empty folder or no readable sheet ends the run as failed before any profile is written.

Known limits, accepted rather than fixed:

- **The sheets are the authority.** Anyone who can edit a group's sheet decides who appears in that group, and with what size. The app trusts the club Drive's own sharing. A member added to a second sheet surfaces as a warning, nothing more.
- **Cron reuses the project secret key.** It reads the same `service_role_key` Vault secret as `notify_email_event` rather than a single-purpose secret. Rotating that key (see [Automated emails](#one-time-setup)) covers both.

### Setup

1. In the **existing** Google Cloud project, the one holding the OAuth client that Supabase Auth uses for Google sign-in, enable the **Google Drive API** and **Google Sheets API**. Then create a service account (no roles) and a JSON key for it. Don't create a separate project. Enabling the APIs doesn't change sign-in or the consent screen, and a service account with no roles can't touch anything else in the project.
2. Share the groups folder with the service account's email as **Viewer**. That's the only thing it can see. The function asks for read-only scopes (`drive.metadata.readonly`, `spreadsheets.readonly`).
3. Set the function's secrets and deploy:
   ```bash
   supabase secrets set GOOGLE_SERVICE_ACCOUNT_JSON="$(cat key.json)" GROUP_SHEETS_FOLDER_ID=<folder id from its URL>
   supabase secrets set GROUP_SHEET_TAB="Members"   # optional, once the tab name is standardised
   supabase functions deploy sync-member-groups --no-verify-jwt
   ```
   `--no-verify-jwt` for the same reason as `send-email`: the cron caller presents the project secret key, not a JWT. `withSupabase({ auth: ['user', 'secret'] })` accepts that or a signed-in user, and the function then requires the user to be an admin. Anything else is rejected before Google is touched.
4. Apply `20261104000000_profiles_column_grants.sql`, then `20261104010000_member_groups.sql`. The cron call reuses the `edge_functions_url`/`service_role_key` Vault secrets from [Automated emails](#one-time-setup). If `pg_cron` is off, the migration prints a notice and the button still works.

To rotate the key, create a new one, `supabase secrets set` it, and delete the old one in Google Cloud. Nothing needs redeploying.

## Inventory audits

An inventory audit is someone standing in the hardware storage facility scanning everything on the shelf. The admin "Inventory audit" screen (`/adminHome/inventory/audit`) lists past audits newest first with a single badge for each — **All accounted for**, **N missing**, or **N discrepancies** — and a **New audit** button that opens the live scan at `/adminHome/inventory/audit/new`. Clicking a past audit opens its report at `/adminHome/inventory/audit/:id`.

The scan screen loads every serialised hardware unit, marks each one as expected on the shelf or out on loan, then counts down as barcodes arrive. Hardware is scanned in any order and each barcode counts once; the running lists are **Missing** (selected by default — it's the one you walk the shelf against, and the only one that gets shorter as you work), **Confirmed**, **Checked out** and **Flagged**. Each read lands on the viewfinder as a marker the way the hand-off scan does: a green tick for a unit counted, a neutral tick for a label scanned twice, an amber warning for a unit found on the shelf that the records say is out on loan, and a red cross for a barcode matching nothing in inventory. It uses the same `useBarcodeScanner` hook as the checkout, return and hand-off flows — see [Hardware loans](#hardware-loans) for how that works and why the polyfill is there — differing only in that it never stops: every read restarts the camera loop, because an audit is dozens of scans in a row rather than one verification. Serial numbers are normalised through `normalizeSerialNumber` in [`src/lib/serialNumber.ts`](src/lib/serialNumber.ts), shared with those three flows, so a label reading `HJXPP41T5` matches a unit stored as `SYN-HJXPP41T5`. Typing a serial by hand does the same thing as scanning it, for a camera that won't focus, a peeling label, or a browser with no scanner at all.

Five outcomes are recorded per unit, and they're what the report is built from:

| Outcome | What it means |
| --- | --- |
| Confirmed | Expected on the shelf, and scanned |
| Missing | The records placed it in stock, but it was never scanned |
| Checked out | Out on an approved loan, so its absence is accounted for |
| Found in stock | Scanned on the shelf although the records say it's out on loan — a return that was never recorded, or the wrong unit handed over |
| Not recognised | A barcode matching no unit in inventory |

"Out on loan" is the same rule as everywhere else in the app: reserved on an approved `loan_requests` row whose `loan_request_items.returned_at` is still null. Consumables never appear — they have no `equipment_units` rows to scan, and `quantity_total` is their whole stock record.

Nothing is written until **Finish audit**. A half-saved audit abandoned by a phone going to sleep mid-shelf would be indistinguishable from a real finding of mass disappearance, and an audit is only meaningful as a complete statement about a moment. Finishing records **every** unit in inventory, not just the scanned ones: a report that listed only what turned up couldn't be read back as "these two were missing", and the absences are the finding.

### Why a report is a snapshot

`inventory_audits` and `inventory_audit_entries` copy in the serial number, the product name and the borrower's name alongside the foreign keys, the same way `audit_log` snapshots its actor. The interesting question about a three-month-old audit is *what did we find that day*; recomputing it against today's inventory would answer a different question every time it was opened, and would answer nothing at all for a unit since deleted. The report screen therefore re-checks none of it, and says as much under the list. The one thing it doesn't show is the product photo — an image fetched today for a unit that has since been re-photographed would be the only part of the page not from that day.

Rows arrive solely through `record_inventory_audit(p_entries jsonb, p_note text)`, a `SECURITY DEFINER` function: the audit row and its entries land in one transaction, the counts are derived from the entries server-side so they can't disagree with them, and neither table carries an insert, update or delete policy or grant. An admin can read every audit and write none of them directly; a member can read none. Recording one also writes an `inventory_audit.recorded` entry to `audit_log`, so it shows up on the App audit log beside everything else.

### Applying the migration

[`supabase/migrations/20260924000000_inventory_audits.sql`](supabase/migrations/20260924000000_inventory_audits.sql), the same way as the others — paste it into the Supabase SQL editor (see the note at the end of [App audit log](#app-audit-log) about why `supabase db push` is not interchangeable here). It depends on `equipment`/`equipment_units`, `loan_request_items` and the `audit_write` helper from `20260921000000_audit_log.sql`, so run those first. It needs no secrets and is safe to re-run.

## App audit log

The admin "App audit log" screen (`/adminHome/audit-log`) is a single, searchable history of what has happened in the app: who did it, what it affected, and which fields changed. It covers sign-ups, role changes and profile edits; hardware items, units and add-on links being created, edited or removed; checkout requests being submitted, approved, denied, cancelled or deleted, and the items on them (including a member requesting or being given a return); and edits to the email templates (including a template being turned on or off). Rows are filterable by Members / Inventory / Loans / Emails and open to a detail view with the field-level before-and-after.

Entries are written by Postgres triggers, not by the frontend — see [`supabase/migrations/20260921000000_audit_log.sql`](supabase/migrations/20260921000000_audit_log.sql). This app talks straight to PostgREST from the browser, so a log written by the client would only ever contain what the client remembered to report and would miss anything done from the SQL editor, an Edge Function, or a future second client. The acting user comes from `auth.uid()`, the same mechanism the email triggers rely on; an entry with no actor is genuinely not a signed-in user (a scheduled function, a service-role script, or a direct database change) and the screen shows it as **System**.

A few deliberate limits:

- **Personal details are not copied into the log.** A change to a member's phone number, student ID or address is recorded as having happened, without the old and new values — the audit table is append-only and kept forever, so storing them would create a second permanent copy of data a member can otherwise correct. Non-sensitive fields (role, item name, quantity, replacement value, a template's subject line) keep their full before/after.
- **An email template's body** is recorded as edited rather than diffed; the template itself is the source of truth for how it reads now.
- **`loan_request_availability` is not audited.** One checkout writes dozens of rows there (one per free hour in the 14-day grid) and the grid is already visible in full on the loan detail screen.
- **Emails actually sent are not duplicated here** — they have their own richer surface in `email_log` and the "Sent email log" screen, which keeps the rendered body and the provider's error.
- Logging is fire-and-forget, like `notify_email_event`: if a write to `audit_log` fails it raises a server warning and the original write still succeeds, rather than an admin being unable to add a hardware item because the audit table hiccuped.

The table is admin-readable and has no insert, update or delete policy or grant at all, and the helper functions behind the triggers are revoked from `anon`/`authenticated`, so nothing holding a user's JWT can write, rewrite or erase an entry — not through the table and not through a `SECURITY DEFINER` function. It starts empty: history before the migration was applied was never captured and isn't invented.

### Retention

`audit_log` takes a row for every write the app makes, so it's pruned rather than kept forever: `prune_audit_log(months)` deletes entries older than the given number of months, and the migration schedules it weekly via `pg_cron` (Sundays 03:30 UTC) keeping **12 months**. The screen states the policy under the list, so if you change the interval, change `AUDIT_LOG_RETENTION_MONTHS` in [`src/lib/auditLog.ts`](src/lib/auditLog.ts) to match.

`pg_cron` is available on Supabase but off by default, and the migration doesn't enable it — enabling an extension is a project-level decision, and failing the whole migration over an optional one would be worse. If it isn't on, everything else still applies, the migration prints a notice, and the log simply grows. Turn it on under **Database → Extensions** in the dashboard and re-run the migration to pick up the schedule. To check or change it afterwards:

```sql
select * from cron.job where jobname = 'prune-audit-log';
select cron.schedule('prune-audit-log', '30 3 * * 0', 'select public.prune_audit_log(24)');  -- keep 24 months instead
select public.prune_audit_log(12);  -- run it once, by hand
```

### Applying the migration

Paste these into the Supabase SQL editor in order, the same way the other migrations in this repo have been applied — [`20260921000000_audit_log.sql`](supabase/migrations/20260921000000_audit_log.sql), then [`20260922000000_loan_item_return.sql`](supabase/migrations/20260922000000_loan_item_return.sql) (which redefines one of the audit triggers, so it has to come second), then [`20260923000000_loan_item_signature.sql`](supabase/migrations/20260923000000_loan_item_signature.sql). None needs secrets, and all are safe to re-run.

`supabase db push` is **not** interchangeable here: it applies every local migration the remote `supabase_migrations.schema_migrations` table has no record of, and since this project's migrations were run by hand in the SQL editor, that table doesn't know about them — so a push would attempt to replay all of them, not just this one. Check with `supabase migration list` (read-only) before pushing anything. To move to CLI-managed migrations, mark the already-applied ones with `supabase migration repair --status applied <version>` for each, then `supabase db push` handles this and future migrations normally.

