import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  retrieveSubscription: vi.fn(),
  updateCustomer: vi.fn(),
  subscriptionUpserts: [] as any[],
  userUpdates: [] as any[]
}));

vi.mock('@/utils/stripe/config', () => ({
  stripe: {
    subscriptions: { retrieve: mocks.retrieveSubscription },
    customers: { update: mocks.updateCustomer }
  }
}));

// Minimal stand-in for the Supabase tables this flow touches.
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: { id: 'user-uuid' }, error: null })
        })
      }),
      upsert: async (rows: any[]) => {
        if (table === 'subscriptions') mocks.subscriptionUpserts.push(...rows);
        return { error: null };
      },
      update: (values: any) => ({
        eq: async () => {
          if (table === 'users') mocks.userUpdates.push(values);
          return { error: null };
        }
      })
    })
  })
}));

import { manageSubscriptionStatusChange } from '@/utils/supabase/admin';

const address = {
  line1: '1 Main St',
  line2: null,
  city: 'Amsterdam',
  state: null,
  postal_code: '1011AA',
  country: 'NL'
};

const subscription = (overrides: {
  quantity?: number;
  phone?: string | null;
}) => ({
  id: 'sub_1',
  metadata: {},
  status: 'active',
  items: {
    data: [{ price: { id: 'price_team' }, quantity: overrides.quantity ?? 1 }]
  },
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  current_period_start: 1700000000,
  current_period_end: 1702592000,
  created: 1700000000,
  ended_at: null,
  trial_start: null,
  trial_end: null,
  default_payment_method: {
    customer: 'cus_1',
    type: 'card',
    card: { brand: 'visa', last4: '4242' },
    billing_details: {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: overrides.phone ?? null,
      address
    }
  }
});

describe('manageSubscriptionStatusChange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.subscriptionUpserts.length = 0;
    mocks.userUpdates.length = 0;
  });

  it('stores the seat count from the subscription item', async () => {
    mocks.retrieveSubscription.mockResolvedValue(subscription({ quantity: 5 }));
    await manageSubscriptionStatusChange('sub_1', 'cus_1', false);
    expect(mocks.subscriptionUpserts[0].quantity).toBe(5);
  });

  it('saves name and address when the customer gave no phone', async () => {
    mocks.retrieveSubscription.mockResolvedValue(subscription({ phone: null }));
    await manageSubscriptionStatusChange('sub_1', 'cus_1', true);

    expect(mocks.updateCustomer).toHaveBeenCalledWith('cus_1', {
      name: 'Ada Lovelace',
      address: {
        line1: '1 Main St',
        city: 'Amsterdam',
        postal_code: '1011AA',
        country: 'NL'
      }
    });
    expect(mocks.userUpdates[0].billing_address).toEqual(address);
  });

  it('still sends the phone when the customer gave one', async () => {
    mocks.retrieveSubscription.mockResolvedValue(
      subscription({ phone: '+31612345678' })
    );
    await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
    expect(mocks.updateCustomer.mock.calls[0][1]).toMatchObject({
      name: 'Ada Lovelace',
      phone: '+31612345678'
    });
  });
});
