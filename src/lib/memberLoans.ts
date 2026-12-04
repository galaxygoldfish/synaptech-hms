import { supabase } from './supabase'
import { CACHE_KEYS, invalidate, peekValue, refresh } from './queryCache'
import type { LoanRequestItemRole, LoanRequestStatus } from '../types'
import { extensionWindow } from './quarters'

/**
 * The member's own view of their loans — "My hardware loans" and the detail
 * screen behind each row.
 *
 * Separate from loanRequests.ts, which answers the admin's questions about
 * everybody's loans. A member asks different ones: what is this thing, where
 * is my agreement, can I still call this off, when do I have to bring it
 * back. Same tables, different shape, and keeping them apart means the
 * admin's list can't quietly start deciding what a member is shown.
 */

/**
 * What a member's loan is doing right now, in the terms their screen speaks.
 *
 * Deliberately finer-grained than the admin's LoanBucket: 'return_soon' and
 * 'overdue' are both an admin's "still out", but to the person holding the
 * hardware they are a reminder and a problem, and the screen colours them
 * accordingly.
 */
export type MemberLoanState =
  /** Submitted, waiting for an admin to hand it over. Cancellable. */
  | 'checkout_requested'
  /** The member called it off before it was handed over. */
  | 'cancelled'
  /** An admin turned it down. */
  | 'denied'
  /** Out with the member, nothing due soon. */
  | 'active'
  /** Out, and due back inside a week. */
  | 'return_soon'
  /** The member has asked to give it back; an admin hasn't checked it in yet. */
  | 'return_requested'
  /** Out, and past its return date. */
  | 'overdue'
  /** Back on the shelf. */
  | 'returned'

/** How close to the return date counts as "return soon". */
export const RETURN_SOON_DAYS = 7

export interface MemberLoanItem {
  /** loan_request_items.id — what the detail route is keyed on. */
  id: string
  loanRequestId: string
  equipmentId: string
  itemName: string
  itemDescription: string | null
  imageUrl: string | null
  documentationUrl: string | null
  /** Consumables are kept, not returned, and have no serial or return date. */
  isConsumable: boolean
  itemRole: LoanRequestItemRole
  serialNumber: string | null
  requestStatus: LoanRequestStatus
  requestedAt: string
  /** When an admin approved and handed it over — the "checked out on" date. */
  reviewedAt: string | null
  returnDate: string | null
  returnRequestedAt: string | null
  returnedAt: string | null
  /** Whatever copy exists: the member's signed PDF, or the countersigned one. */
  signedAgreementPath: string | null
  /** What the admin wrote when they cancelled the request. Null when the
      member cancelled it themselves, or it wasn't cancelled. */
  cancellationReason: string | null
  /** The answer to "Is this loan for a project group?". Null = not recorded. */
  forProjectGroup: boolean | null
  /** The latest extension's state, or null if none was ever asked for. */
  extensionStatus: ExtensionStatus | null
  /** The date that extension asked for (the new due date once approved). */
  extensionReturnDate: string | null
}

/** loan_request_items.extension_status — see 20261122000000_loan_extensions.sql. */
export type ExtensionStatus = 'pending' | 'approved' | 'denied' | 'withdrawn'

/**
 * One checkout submission and everything in it — the primary item first, then
 * its add-ons in the order the wireframes indent them.
 *
 * Grouped because that's how a member reads the screen and how cancelling
 * works: the Cancel button sits on the primary row and calls off the whole
 * request, add-ons included, because the request is what was submitted.
 */
export interface MemberLoanGroup {
  loanRequestId: string
  requestedAt: string
  primary: MemberLoanItem
  addOns: MemberLoanItem[]
}

/** Add-ons after the primary, and otherwise the order they were created. */
const ROLE_ORDER: Record<LoanRequestItemRole, number> = {
  primary: 0,
  required_addon: 1,
  optional_addon: 2,
}

/**
 * What state one item is in. Pure, so the screens, their tests and any future
 * caller all read the same rules.
 *
 * Order matters and is the argument: returned is terminal and wins over
 * everything (hardware handed back late is returned, not overdue — nothing
 * about it is outstanding). A pending request is only ever "requested",
 * whatever its return date says, because nobody has the hardware yet.
 */
export function memberLoanState(item: MemberLoanItem, now: Date = new Date()): MemberLoanState {
  if (item.requestStatus === 'cancelled') return 'cancelled'
  if (item.requestStatus === 'denied') return 'denied'
  if (item.returnedAt) return 'returned'
  if (item.requestStatus === 'pending') return 'checkout_requested'

  // Approved and still out.
  if (item.returnRequestedAt) return 'return_requested'
  // Consumables are kept — there is no date for them to be late against.
  if (!item.returnDate) return 'active'

  const due = new Date(`${item.returnDate}T00:00:00`)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  if (due < today) return 'overdue'

  const soonest = new Date(today)
  soonest.setDate(soonest.getDate() + RETURN_SOON_DAYS)
  return due <= soonest ? 'return_soon' : 'active'
}

/** True once the hardware is the member's problem rather than a pending ask. */
export function isOutWithMember(state: MemberLoanState): boolean {
  return (
    state === 'active' || state === 'return_soon' || state === 'return_requested' || state === 'overdue'
  )
}

/**
 * How a loan is coloured on the member's home screen — the "My hardware"
 * cards.
 *
 * Deliberately not memberLoanState: the home screen is stricter about the
 * due date. Hardware due *today* is already overdue here (the card is red and
 * new checkouts are blocked), where the loans list only calls it overdue once
 * the date has passed. Date alone decides it, so a loan the member has asked
 * to return still counts as overdue until an admin actually checks it in.
 */
export type HomeLoanTone = 'active' | 'due_soon' | 'overdue'

export function homeLoanTone(item: MemberLoanItem, now: Date = new Date()): HomeLoanTone {
  if (!item.returnDate) return 'active'

  const due = new Date(`${item.returnDate}T00:00:00`)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  if (due <= today) return 'overdue'

  const soonest = new Date(today)
  soonest.setDate(soonest.getDate() + RETURN_SOON_DAYS)
  return due <= soonest ? 'due_soon' : 'active'
}

interface ItemRow {
  id: string
  loan_request_id: string
  equipment_id: string
  equipment_unit_id: string | null
  item_role: string
  return_date: string | null
  returned_at: string | null
  return_requested_at: string | null
  signed_agreement_path: string | null
  extension_status: string | null
  extension_return_date: string | null
}

interface RequestRow {
  id: string
  status: string
  requested_at: string
  reviewed_at: string | null
  cancellation_reason: string | null
  for_project_group?: boolean | null
}

interface EquipmentRow {
  id: string
  name: string
  description: string | null
  image_url: string | null
  product_type: string
  documentation_url: string | null
}

interface UnitRow {
  id: string
  serial_number: string
}

const EQUIPMENT_COLUMNS = 'id, name, description, image_url, product_type, documentation_url'

/**
 * Zips the four tables a member's list needs into MemberLoanItems.
 *
 * Plain queries joined client-side rather than a PostgREST embedded select —
 * the same reasoning as fetchLoanRequestItems and fetchEquipmentAddonOptions:
 * these relationships would probably embed fine, but doing it this way
 * sidesteps schema-cache fragility entirely.
 */
function zipItems(
  requests: RequestRow[],
  items: ItemRow[],
  equipmentRows: EquipmentRow[],
  unitRows: UnitRow[],
): MemberLoanItem[] {
  const requestById = new Map(requests.map((request) => [request.id, request]))
  const equipmentById = new Map(equipmentRows.map((equipment) => [equipment.id, equipment]))
  const unitById = new Map(unitRows.map((unit) => [unit.id, unit]))

  return items.flatMap((item) => {
    const request = requestById.get(item.loan_request_id)
    const equipment = equipmentById.get(item.equipment_id)
    if (!request || !equipment) return []

    return [
      {
        id: item.id,
        loanRequestId: item.loan_request_id,
        equipmentId: item.equipment_id,
        itemName: equipment.name,
        itemDescription: equipment.description,
        imageUrl: equipment.image_url,
        documentationUrl: equipment.documentation_url,
        isConsumable: equipment.product_type === 'consumable',
        itemRole: item.item_role as LoanRequestItemRole,
        serialNumber: item.equipment_unit_id
          ? (unitById.get(item.equipment_unit_id)?.serial_number ?? null)
          : null,
        requestStatus: request.status as LoanRequestStatus,
        requestedAt: request.requested_at,
        reviewedAt: request.reviewed_at,
        returnDate: item.return_date,
        returnRequestedAt: item.return_requested_at,
        returnedAt: item.returned_at,
        signedAgreementPath: item.signed_agreement_path,
        cancellationReason: request.cancellation_reason,
        forProjectGroup: request.for_project_group ?? null,
        extensionStatus: (item.extension_status ?? null) as ExtensionStatus | null,
        extensionReturnDate: item.extension_return_date ?? null,
      },
    ]
  })
}

const REQUEST_COLUMNS = 'id, status, requested_at, reviewed_at, cancellation_reason, for_project_group'

const ITEM_COLUMNS =
  'id, loan_request_id, equipment_id, equipment_unit_id, item_role, return_date, returned_at, return_requested_at, signed_agreement_path, extension_status, extension_return_date'

/**
 * Everything a member has ever checked out, newest request first, grouped by
 * the submission it belonged to.
 *
 * A request with no primary item is dropped rather than rendered headless:
 * every submission has one by construction (see submitLoanRequest), so a
 * group without one is a broken row, and showing add-ons floating with
 * nothing to indent under would be worse than showing nothing.
 *
 * One round trip: all four tables are read side by side rather than each
 * query waiting on the ids the previous one returned. Members can read the
 * whole catalog and every unit (they're the public inventory), and RLS
 * limits loan_request_items to the member's own; the items are also
 * filtered to this member's requests below, so the result is right even for
 * a caller who can see more.
 */
async function loadMemberLoans(userId: string): Promise<MemberLoanGroup[]> {
  const [requestsResult, itemsResult, equipmentResult, unitsResult] = await Promise.all([
    supabase
      .from('loan_requests')
      .select(REQUEST_COLUMNS)
      .eq('user_id', userId)
      .order('requested_at', { ascending: false }),
    supabase.from('loan_request_items').select(ITEM_COLUMNS).order('created_at'),
    // Archived products included: old loans still need their names.
    supabase.from('equipment').select(EQUIPMENT_COLUMNS),
    supabase.from('equipment_units').select('id, serial_number'),
  ])
  for (const result of [requestsResult, itemsResult, equipmentResult, unitsResult]) {
    if (result.error) throw result.error
  }

  const requests = (requestsResult.data ?? []) as RequestRow[]
  if (requests.length === 0) return []

  const requestIds = new Set(requests.map((request) => request.id))
  const items = ((itemsResult.data ?? []) as ItemRow[]).filter((item) => requestIds.has(item.loan_request_id))

  const hydrated = zipItems(
    requests,
    items,
    (equipmentResult.data ?? []) as EquipmentRow[],
    (unitsResult.data ?? []) as UnitRow[],
  )
  const byRequest = new Map<string, MemberLoanItem[]>()
  for (const item of hydrated) {
    const bucket = byRequest.get(item.loanRequestId)
    if (bucket) bucket.push(item)
    else byRequest.set(item.loanRequestId, [item])
  }

  return requests.flatMap((request) => {
    const group = (byRequest.get(request.id) ?? []).sort(
      (a, b) => ROLE_ORDER[a.itemRole] - ROLE_ORDER[b.itemRole],
    )
    const primary = group.find((item) => item.itemRole === 'primary')
    if (!primary) return []

    return [
      {
        loanRequestId: request.id,
        requestedAt: request.requested_at,
        primary,
        addOns: group.filter((item) => item.itemRole !== 'primary'),
      },
    ]
  })
}

function memberLoansKey(userId: string): string {
  return `${CACHE_KEYS.memberLoans}${userId}`
}

/**
 * A member's loans (see loadMemberLoans), always fresh — an admin's hand-off
 * or return happens in another browser, and Home decides its overdue block
 * from this. Screens read it through useMemberLoans, which paints the last
 * copy (peekMemberLoans) while this runs.
 */
export async function fetchMemberLoans(userId: string): Promise<MemberLoanGroup[]> {
  return [...(await refresh(memberLoansKey(userId), () => loadMemberLoans(userId)))]
}

/** The last loans loaded for this member, however old, or null — synchronously,
    for a first paint. Display only. */
export function peekMemberLoans(userId: string): MemberLoanGroup[] | null {
  const groups = peekValue<MemberLoanGroup[]>(memberLoansKey(userId))
  return groups ? [...groups] : null
}

/**
 * The hardware a member currently has out — what "My hardware" on the home
 * screen lists. Every item, add-ons included, that has been handed over and
 * not yet checked back in. Consumables are kept rather than lent, so they are
 * not loans and never appear here.
 *
 * Soonest due first, which puts anything overdue at the front.
 */
export function activeHardwareLoans(groups: MemberLoanGroup[]): MemberLoanItem[] {
  return groups
    .flatMap((group) => [group.primary, ...group.addOns])
    .filter((item) => !item.isConsumable && isOutWithMember(memberLoanState(item)))
    .sort((a, b) => (a.returnDate ?? '9999-12-31').localeCompare(b.returnDate ?? '9999-12-31'))
}

/**
 * One item, for the detail screen behind a row. Always fresh — the screen
 * offers cancel and return, so it must not act on a cached copy. Two round
 * trips: the item, then its request, product and unit side by side.
 */
export async function fetchMemberLoanItem(itemId: string): Promise<MemberLoanItem> {
  const { data: item, error: itemError } = await supabase
    .from('loan_request_items')
    .select(ITEM_COLUMNS)
    .eq('id', itemId)
    .single()
  if (itemError) throw itemError
  const row = item as ItemRow

  const [requestResult, equipmentResult, unitResult] = await Promise.all([
    supabase.from('loan_requests').select(REQUEST_COLUMNS).eq('id', row.loan_request_id).single(),
    supabase.from('equipment').select(EQUIPMENT_COLUMNS).eq('id', row.equipment_id),
    row.equipment_unit_id
      ? supabase.from('equipment_units').select('id, serial_number').eq('id', row.equipment_unit_id)
      : null,
  ])
  if (requestResult.error) throw requestResult.error
  if (equipmentResult.error) throw equipmentResult.error
  if (unitResult?.error) throw unitResult.error

  const [hydrated] = zipItems(
    [requestResult.data as RequestRow],
    [row],
    (equipmentResult.data ?? []) as EquipmentRow[],
    (unitResult?.data ?? []) as UnitRow[],
  )
  if (!hydrated) throw new Error('This loan could not be loaded.')
  return hydrated
}

/**
 * Calls off a checkout request that hasn't been handed over yet.
 *
 * Per request, not per item: the Cancel button sits on the primary row but
 * the thing being called off is the whole submission, add-ons included —
 * they were asked for together and there is no way to collect half of one.
 *
 * The `.eq('status', 'pending')` is the same guard the RLS policy applies,
 * repeated here so a request approved while the member sat on the screen
 * updates nothing rather than being refused as a permissions error. The
 * caller re-reads either way.
 */
export async function cancelLoanRequest(loanRequestId: string): Promise<void> {
  const { error } = await supabase
    .from('loan_requests')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', loanRequestId)
    .eq('status', 'pending')

  // Cancelling also releases the request's units.
  invalidate(CACHE_KEYS.memberLoans)
  invalidate(CACHE_KEYS.equipmentAvailability)
  if (error) throw error
}

const LOAN_AGREEMENTS_BUCKET = 'loan-agreements'

/**
 * The loan moved on while the member was looking at it — returned, or the
 * extension already decided — so the request or withdrawal matched nothing.
 * Thrown rather than reporting success for a change that didn't happen.
 */
export class ExtensionUnavailableError extends Error {
  constructor() {
    super('This loan changed while you were on this page. Go back to see where it stands.')
    this.name = 'ExtensionUnavailableError'
  }
}

// What guard_member_loan_item_update (20261122000000_loan_extensions.sql)
// raises for a request it refuses on purpose. Written for people, so they're
// shown as they are rather than collapsed into "please try again" — which
// would invite exactly the retry the cooldown exists to stop.
const EXTENSION_REFUSALS = [
  'Please wait a few minutes before asking for another extension',
  'That return date cannot be used for an extension',
]

/** What to tell the member when requesting or withdrawing an extension fails. */
export function extensionErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ExtensionUnavailableError) return error.message
  const message = (error as { message?: unknown } | null)?.message
  if (typeof message === 'string' && EXTENSION_REFUSALS.includes(message)) return `${message}.`
  return fallback
}

/**
 * Whether the member can ask to extend this loan today: hardware they hold,
 * not on its way back, no extension already waiting, inside the extension
 * window (the last two weeks of the quarter), and not already extended past
 * this quarter's end — one extension per window. Overdue loans qualify; the
 * point is to stop the hardware coming back just to go out again.
 */
export function canExtend(item: MemberLoanItem, now: Date = new Date()): boolean {
  if (item.isConsumable || item.requestStatus !== 'approved') return false
  if (item.returnedAt || item.returnRequestedAt || !item.returnDate) return false
  if (item.extensionStatus === 'pending') return false
  const window = extensionWindow(now)
  if (!window?.isOpen) return false
  return item.returnDate <= window.closesOn
}

export interface RequestExtensionInput {
  item: MemberLoanItem
  userId: string
  /** `YYYY-MM-DD`, within the window's maxDate. */
  newReturnDate: string
  /** The agreement re-signed with the new date (buildLoanAgreementPdf). */
  agreementFile: File
  signatureName: string
  /** `YYYY-MM-DD`. */
  signatureDate: string
}

/**
 * Asks for an extension: stores the newly signed agreement as an object of
 * its own — named for the moment of asking, so no earlier agreement is ever
 * overwritten — then flags the item. Upload first, so an admin is never shown
 * a request whose agreement is missing; a failure the other way round would
 * leave an unused PDF, which is harmless. Who and when, and the date being
 * replaced, are stamped by the database.
 */
export async function requestExtension(input: RequestExtensionInput): Promise<void> {
  try {
    const { item } = input
    const path = `${input.userId}/${item.loanRequestId}/${item.equipmentId}-extension-${Date.now()}.pdf`
    const { error: uploadError } = await supabase.storage
      .from(LOAN_AGREEMENTS_BUCKET)
      .upload(path, input.agreementFile, { contentType: 'application/pdf' })
    if (uploadError) throw uploadError

    const { data, error } = await supabase
      .from('loan_request_items')
      .update({
        extension_status: 'pending',
        extension_return_date: input.newReturnDate,
        extension_agreement_path: path,
        extension_signature_name: input.signatureName,
        extension_signature_date: input.signatureDate,
      })
      .eq('id', item.id)
      .is('returned_at', null)
      .select('id')
    if (error) throw error
    if (!data || data.length === 0) throw new ExtensionUnavailableError()
  } finally {
    invalidate(CACHE_KEYS.memberLoans)
  }
}

/** Withdraws an extension nobody has decided on yet. */
export async function withdrawExtension(itemId: string): Promise<void> {
  try {
    const { data, error } = await supabase
      .from('loan_request_items')
      .update({ extension_status: 'withdrawn' })
      .eq('id', itemId)
      .eq('extension_status', 'pending')
      .select('id')
    if (error) throw error
    if (!data || data.length === 0) throw new ExtensionUnavailableError()
  } finally {
    invalidate(CACHE_KEYS.memberLoans)
  }
}
