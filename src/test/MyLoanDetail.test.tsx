import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { useAuth } from '../context/AuthContext'
import { canExtend, cancelLoanRequest, fetchMemberLoanItem, withdrawExtension, type MemberLoanItem } from '../lib/memberLoans'
import { cancelReturnRequest, fetchAvailability } from '../lib/availability'
import { fetchSignedAgreementUrl } from '../lib/loanRequests'
import MyLoanDetail from '../components/user-dashboard/MyLoanDetail'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))

vi.mock('../lib/memberLoans', async () => {
  const actual = await vi.importActual<typeof import('../lib/memberLoans')>('../lib/memberLoans')
  return {
    ...actual,
    fetchMemberLoanItem: vi.fn(),
    cancelLoanRequest: vi.fn(),
    canExtend: vi.fn(),
    withdrawExtension: vi.fn(),
  }
})

vi.mock('../lib/loanRequests', async () => {
  const actual = await vi.importActual<typeof import('../lib/loanRequests')>('../lib/loanRequests')
  return { ...actual, fetchSignedAgreementUrl: vi.fn() }
})

vi.mock('../lib/availability', async () => {
  const actual = await vi.importActual<typeof import('../lib/availability')>('../lib/availability')
  return { ...actual, cancelReturnRequest: vi.fn(), fetchAvailability: vi.fn(), saveAvailability: vi.fn() }
})

const mockSession = { user: { id: 'member-1', email: 'bob@uw.edu' } } as unknown as Session

const memberProfile = {
  id: 'member-1',
  first_name: 'Bob',
  last_name: 'Reyes',
  role: 'member' as const,
  uw_email: 'bob@uw.edu',
  discord: 'bobreyes',
  address: '123 Way',
}

function item(overrides: Partial<MemberLoanItem> = {}): MemberLoanItem {
  return {
    id: 'item-1',
    loanRequestId: 'req-1',
    equipmentId: 'eq-1',
    itemName: 'Muse 2',
    itemDescription: 'A headband-style forehead EEG recording device',
    imageUrl: null,
    documentationUrl: 'https://example.com/muse-2',
    isConsumable: false,
    itemRole: 'primary',
    serialNumber: 'SYN-HJXPP41T5',
    requestStatus: 'approved',
    requestedAt: '2026-06-23T17:30:00Z',
    reviewedAt: '2026-06-23T18:00:00Z',
    returnDate: '2099-09-01',
    returnRequestedAt: null,
    returnedAt: null,
    signedAgreementPath: 'member/req-1/eq-1.pdf',
    cancellationReason: null,
    forProjectGroup: null,
    extensionStatus: null,
    extensionReturnDate: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(fetchMemberLoanItem).mockReset().mockResolvedValue(item())
  vi.mocked(cancelLoanRequest).mockReset().mockResolvedValue(undefined)
  vi.mocked(canExtend).mockReset().mockReturnValue(false)
  vi.mocked(withdrawExtension).mockReset().mockResolvedValue(undefined)
  vi.mocked(fetchSignedAgreementUrl).mockReset().mockResolvedValue('https://signed.example/a.pdf')
  vi.mocked(cancelReturnRequest).mockReset().mockResolvedValue(undefined)
  vi.mocked(fetchAvailability).mockReset().mockResolvedValue([])
  vi.stubGlobal('open', vi.fn())
  vi.mocked(useAuth).mockReturnValue({
    session: mockSession,
    profile: memberProfile,
    loading: false,
    accountError: false,
    profileFetchError: false,
    signInWithGoogle: vi.fn(),
    signOut: vi.fn(),
    updateProfile: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>)
})

function renderDetail() {
  const router = createMemoryRouter(
    [
      { path: '/home/loans/:id', element: <MyLoanDetail /> },
      { path: '/home/loans', element: <p>My hardware loans</p> },
      { path: '/home/loans/:id/return', element: <p>Return availability for item-1</p> },
      { path: '/home/loans/:id/extend', element: <p>Extend item-1</p> },
    ],
    { initialEntries: ['/home/loans/item-1'] },
  )
  return render(<RouterProvider router={router} />)
}

describe('MyLoanDetail', () => {
  it('describes the item and what its loan is doing', async () => {
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Muse 2' })).toBeInTheDocument()
    expect(screen.getByText('A headband-style forehead EEG recording device')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.getByText('Checked out on June 23rd, 2026')).toBeInTheDocument()
    expect(screen.getByText('Return by September 1st, 2099')).toBeInTheDocument()
  })

  // ── Which actions each state offers ─────────────────────────

  it('offers a return on a loan the member is holding', async () => {
    renderDetail()

    expect(await screen.findByRole('button', { name: /start return/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /cancel request/i })).not.toBeInTheDocument()
  })

  it('offers cancelling and editing availability on a request', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'pending' }))
    renderDetail()

    expect(await screen.findByRole('button', { name: /cancel request/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /edit checkout availability/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /start return/i })).not.toBeInTheDocument()
  })

  it('shows the reason when an admin cancelled the request', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(
      item({ requestStatus: 'cancelled', cancellationReason: 'This unit failed inspection.' }),
    )
    renderDetail()

    expect(await screen.findByText('Reason for cancellation')).toBeInTheDocument()
    expect(screen.getByText('This unit failed inspection.')).toBeInTheDocument()
  })

  it('shows no reason when the member cancelled it themselves', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'cancelled' }))
    renderDetail()

    expect(await screen.findByText('Cancelled')).toBeInTheDocument()
    expect(screen.queryByText('Reason for cancellation')).not.toBeInTheDocument()
  })

  it('offers neither on a loan that is over', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ returnedAt: '2026-09-02T14:00:00Z' }))
    renderDetail()

    expect(await screen.findByText('Returned')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /start return/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /cancel request/i })).not.toBeInTheDocument()
    // The reading actions stay: the agreement is still theirs to keep.
    expect(
      screen.getByRole('button', { name: /download signed hardware loan agreement/i }),
    ).toBeInTheDocument()
  })

  it('sends Start return to the availability step', async () => {
    renderDetail()

    await userEvent.click(await screen.findByRole('button', { name: /start return/i }))

    expect(await screen.findByText('Return availability for item-1')).toBeInTheDocument()
  })

  // A return already raised: the way forward is gone, and what is left is
  // changing the hours or withdrawing the ask.
  it('offers withdrawing and editing once a return has been requested', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(
      item({ returnRequestedAt: '2026-09-10T10:00:00Z' }),
    )
    renderDetail()

    expect(await screen.findByText('Processing return request')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /cancel return request/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /edit return availability/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /start return/i })).not.toBeInTheDocument()
  })

  // Withdrawing is only the asking — the hardware stays out, so the loan goes
  // back to active rather than ending and the member stays on the screen.
  it('withdraws a return request without ending the loan', async () => {
    vi.mocked(fetchMemberLoanItem)
      .mockResolvedValueOnce(item({ returnRequestedAt: '2026-09-10T10:00:00Z' }))
      .mockResolvedValue(item())
    renderDetail()

    await userEvent.click(await screen.findByRole('button', { name: /cancel return request/i }))
    const dialog = screen.getByRole('dialog', { name: /withdraw this return request/i })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw request' }))

    await waitFor(() => expect(cancelReturnRequest).toHaveBeenCalledWith('req-1', 'item-1'))
    expect(await screen.findByText('Active')).toBeInTheDocument()
    expect(screen.queryByText('My hardware loans')).not.toBeInTheDocument()
  })

  it('opens the availability editor on the right set of hours', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'pending' }))
    renderDetail()

    await userEvent.click(
      await screen.findByRole('button', { name: /edit checkout availability/i }),
    )

    expect(
      await screen.findByRole('dialog', { name: /edit checkout availability/i }),
    ).toBeInTheDocument()
  })

  // ── The agreement ──────────────────────────────────────────

  it('opens whichever copy of the agreement is on the record', async () => {
    renderDetail()

    await userEvent.click(
      await screen.findByRole('button', { name: /download signed hardware loan agreement/i }),
    )

    expect(fetchSignedAgreementUrl).toHaveBeenCalledWith('member/req-1/eq-1.pdf', { download: true })
  })

  // Nothing to download is not a broken button; it is no button.
  it('hides the agreement row when there is no file', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ signedAgreementPath: null }))
    renderDetail()

    await screen.findByRole('heading', { name: 'Muse 2' })
    expect(
      screen.queryByRole('button', { name: /download signed hardware loan agreement/i }),
    ).not.toBeInTheDocument()
  })

  it('says so when the agreement will not open', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(fetchSignedAgreementUrl).mockRejectedValue(new Error('offline'))
    renderDetail()

    await userEvent.click(
      await screen.findByRole('button', { name: /download signed hardware loan agreement/i }),
    )

    expect(await screen.findByText(/could not open your loan agreement/i)).toBeInTheDocument()
    consoleError.mockRestore()
  })

  // ── Documentation and support ──────────────────────────────

  it('opens the product documentation when there is any', async () => {
    renderDetail()

    await userEvent.click(
      await screen.findByRole('button', { name: /view item-specific documentation/i }),
    )

    expect(window.open).toHaveBeenCalledWith(
      'https://example.com/muse-2',
      '_blank',
      'noopener,noreferrer',
    )
  })

  it('hides the documentation row for a product with none', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ documentationUrl: null }))
    renderDetail()

    await screen.findByText(item().itemName)
    expect(
      screen.queryByRole('button', { name: /view item-specific documentation/i }),
    ).not.toBeInTheDocument()
  })

  it('points help and support at the club Discord', async () => {
    renderDetail()

    const help = await screen.findByRole('link', { name: /get help & support/i })
    expect(help).toHaveAttribute('href', 'https://discord.gg/zNKCN5233Y')
  })

  // ── Cancelling from here ───────────────────────────────────

  it('cancels the whole request and returns to the list', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'pending' }))
    renderDetail()

    await userEvent.click(await screen.findByRole('button', { name: /cancel request/i }))
    const dialog = screen.getByRole('dialog', { name: /cancel this request/i })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }))

    expect(cancelLoanRequest).toHaveBeenCalledWith('req-1')
    expect(await screen.findByText('My hardware loans')).toBeInTheDocument()
  })

  it('confirms before cancelling rather than acting on the first click', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'pending' }))
    renderDetail()

    await userEvent.click(await screen.findByRole('button', { name: /cancel request/i }))

    expect(screen.getByRole('dialog', { name: /cancel this request/i })).toBeInTheDocument()
    expect(cancelLoanRequest).not.toHaveBeenCalled()
  })

  it('says so when the loan cannot be loaded', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(fetchMemberLoanItem).mockRejectedValue(new Error('offline'))
    renderDetail()

    expect(await screen.findByText(/could not load this loan/i)).toBeInTheDocument()
    consoleError.mockRestore()
  })
})

describe('MyLoanDetail extensions', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers an extension when the loan can be extended', async () => {
    vi.mocked(canExtend).mockReturnValue(true)
    renderDetail()

    const extend = await screen.findByRole('button', { name: /extend loan/i })
    expect(extend).toBeEnabled()
    await userEvent.click(extend)
    expect(await screen.findByText('Extend item-1')).toBeInTheDocument()
  })

  it('says when extensions open before the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 22, 12))
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ returnDate: '2026-12-15' }))
    renderDetail()

    expect(await screen.findByRole('button', { name: /extend loan/i })).toBeDisabled()
    expect(screen.getByText('Extensions open December 1st, 2026')).toBeInTheDocument()
  })

  it('shows a pending extension and lets the member withdraw it', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(
      item({ extensionStatus: 'pending', extensionReturnDate: '2027-03-10' }),
    )
    renderDetail()

    expect(await screen.findByText('Extension requested — until March 10th, 2027')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /extend loan/i })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /withdraw extension request/i }))
    await waitFor(() => expect(withdrawExtension).toHaveBeenCalledWith('item-1'))
  })

  it('offers no extension on a consumable', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ isConsumable: true, returnDate: null }))
    renderDetail()

    await screen.findByRole('heading', { name: 'Muse 2' })
    expect(screen.queryByRole('button', { name: /extend loan/i })).not.toBeInTheDocument()
  })
})

describe('MyLoanDetail project group answer', () => {
  it.each([
    [true, 'Project group loan: Yes'],
    [false, 'Project group loan: No'],
    [null, 'Project group loan: Not recorded'],
  ])('shows %s as "%s"', async (answer, text) => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ forProjectGroup: answer }))
    renderDetail()

    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  it('shows it on a request that is still pending', async () => {
    vi.mocked(fetchMemberLoanItem).mockResolvedValue(item({ requestStatus: 'pending', forProjectGroup: true }))
    renderDetail()

    expect(await screen.findByText('Project group loan: Yes')).toBeInTheDocument()
  })
})
