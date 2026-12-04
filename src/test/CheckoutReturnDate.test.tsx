import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { useAuth } from '../context/AuthContext'
import { fetchEquipment, fetchEquipmentByIds, peekEquipmentRows } from '../lib/inventory'
import { toISODate } from '../lib/quarters'
import CheckoutReturnDate from '../components/user-dashboard/CheckoutReturnDate'
import type { Equipment } from '../types'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))

vi.mock('../lib/inventory', async () => {
  const actual = await vi.importActual<typeof import('../lib/inventory')>('../lib/inventory')
  return { ...actual, fetchEquipment: vi.fn(), fetchEquipmentByIds: vi.fn(), peekEquipmentRows: vi.fn() }
})

const muse = {
  id: 'eq-1',
  name: 'Muse 2',
  description: null,
  image_url: null,
  product_type: 'hardware',
  category: 'recording',
  quantity_total: 4,
  documentation_url: null,
} as unknown as Equipment

const gel = { ...muse, id: 'eq-2', name: 'Gel pack', product_type: 'consumable', category: null } as unknown as Equipment

beforeEach(() => {
  vi.mocked(peekEquipmentRows).mockReset().mockReturnValue(null)
  vi.mocked(fetchEquipment).mockReset().mockResolvedValue(muse)
  vi.mocked(fetchEquipmentByIds).mockReset().mockResolvedValue([])
  vi.mocked(useAuth).mockReturnValue({
    session: { user: { id: 'member-1', email: 'bob@uw.edu' } } as unknown as Session,
    profile: { id: 'member-1', first_name: 'Bob', last_name: 'Reyes', role: 'member', uw_email: 'bob@uw.edu', discord: 'bob', address: '1 Way' },
    loading: false,
    accountError: false,
    profileFetchError: false,
    signInWithGoogle: vi.fn(),
    signOut: vi.fn(),
    updateProfile: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>)
})

// Shows what the next step received, so a test can read the route state.
function SignAgreementStub() {
  const { state } = useLocation()
  return <p data-testid="next">{JSON.stringify(state)}</p>
}

function renderStep(equipmentId = 'eq-1') {
  const router = createMemoryRouter(
    [
      { path: '/home/checkout/return-date', element: <CheckoutReturnDate /> },
      { path: '/home/checkout/sign-agreement', element: <SignAgreementStub /> },
    ],
    { initialEntries: [{ pathname: '/home/checkout/return-date', state: { equipmentId } }] },
  )
  return render(<RouterProvider router={router} />)
}

function tomorrowIso() {
  return toISODate(new Date(Date.now() + 24 * 60 * 60 * 1000))
}

async function pickReturnDate() {
  const input = await screen.findByLabelText('Select return date')
  fireEvent.change(input, { target: { value: tomorrowIso() } })
}

const continueButton = () => screen.getByRole('button', { name: /confirm|continue|next/i })

describe('CheckoutReturnDate: project group question', () => {
  it('keeps Continue disabled until Yes or No is chosen', async () => {
    renderStep()
    await pickReturnDate()
    expect(screen.getByRole('group', { name: 'Is this loan for a project group?' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Yes' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'No' })).not.toBeChecked()
    expect(continueButton()).toBeDisabled()

    await userEvent.click(screen.getByRole('radio', { name: 'No' }))
    expect(continueButton()).toBeEnabled()
  })

  it('passes No on as false', async () => {
    renderStep()
    await pickReturnDate()
    await userEvent.click(screen.getByRole('radio', { name: 'No' }))
    await userEvent.click(continueButton())
    expect(JSON.parse((await screen.findByTestId('next')).textContent ?? '{}').forProjectGroup).toBe(false)
  })

  it('passes Yes on as true', async () => {
    renderStep()
    await pickReturnDate()
    await userEvent.click(screen.getByRole('radio', { name: 'Yes' }))
    await userEvent.click(continueButton())
    expect(JSON.parse((await screen.findByTestId('next')).textContent ?? '{}').forProjectGroup).toBe(true)
  })

  it('does not ask for a checkout with no hardware, and still continues', async () => {
    vi.mocked(fetchEquipment).mockResolvedValue(gel)
    renderStep('eq-2')
    await screen.findByText('Return not required')
    expect(screen.queryByRole('group', { name: 'Is this loan for a project group?' })).not.toBeInTheDocument()
    expect(continueButton()).toBeEnabled()

    await userEvent.click(continueButton())
    expect(JSON.parse((await screen.findByTestId('next')).textContent ?? '{}')).not.toHaveProperty('forProjectGroup')
  })
})
