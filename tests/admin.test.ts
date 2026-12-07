import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

type Call = { table: string; op: string; payload: unknown };
let calls: Call[] = [];
let subscription: any;

const supabaseClient = {
  from: (table: string) => ({
    select: () => ({
      eq: () => ({
        single: async () => ({ data: { id: 'user-1' }, error: null })
      })
    }),
    upsert: async (payload: unknown) => {
      calls.push({ table, op: 'upsert', payload });
      return { error: null };
    },
    update: (payload: unknown) => ({
      eq: async () => {
        calls.push({ table, op: 'update', payload });
        return { error: null };
      }
    })
  })
};

const customersUpdate = mock.fn(async (..._args: unknown[]) => ({}));
const stripe = {
  subscriptions: { retrieve: async () => subscription },
  customers: { update: customersUpdate }
};

mock.module('@supabase/supabase-js', {
  namedExports: { createClient: () => supabaseClient }
});
mock.module('@/utils/stripe/config', { namedExports: { stripe } });

const { manageSubscriptionStatusChange } = await import(
  '@/utils/supabase/admin'
);

const makeSubscription = (overrides: Record<string, unknown> = {}) => ({
  id: 'sub_1',
  metadata: {},
  status: 'active',
  items: { data: [{ price: { id: 'price_1' }, quantity: 3 }] },
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  current_period_start: 1700000000,
  current_period_end: 1702592000,
  created: 1700000000,
  ended_at: null,
  trial_start: null,
  trial_end: null,
  default_payment_method: null,
  ...overrides
});

const paymentMethod = (billing_details: Record<string, unknown>) => ({
  id: 'pm_1',
  customer: 'cus_1',
  type: 'card',
  card: { brand: 'visa', last4: '4242' },
  billing_details
});

const address = { line1: '1 Main St', city: 'Paris', country: 'FR' };

const upsertedSubscription = () =>
  (calls.find((c) => c.table === 'subscriptions')!.payload as any[])[0];

beforeEach(() => {
  calls = [];
  customersUpdate.mock.resetCalls();
  mock.method(console, 'log', () => {});
});

test('stores the real seat quantity from the subscription item', async () => {
  subscription = makeSubscription();
  await manageSubscriptionStatusChange('sub_1', 'cus_1');
  assert.equal(upsertedSubscription().quantity, 3);
});

test('stores null (not undefined) when the item has no quantity', async () => {
  subscription = makeSubscription({
    items: { data: [{ price: { id: 'price_1' } }] }
  });
  await manageSubscriptionStatusChange('sub_1', 'cus_1');
  assert.equal(upsertedSubscription().quantity, null);
});

test('saves name and address when no phone was entered', async () => {
  subscription = makeSubscription({
    default_payment_method: paymentMethod({
      name: 'Ada Lovelace',
      phone: null,
      address
    })
  });
  await manageSubscriptionStatusChange('sub_1', 'cus_1', true);

  assert.equal(customersUpdate.mock.callCount(), 1);
  const [customerId, params] = customersUpdate.mock.calls[0].arguments as [
    string,
    Record<string, unknown>
  ];
  assert.equal(customerId, 'cus_1');
  assert.deepEqual(params, { name: 'Ada Lovelace', address });
  assert.ok(!('phone' in params));

  const userUpdate = calls.find((c) => c.table === 'users')!;
  assert.deepEqual((userUpdate.payload as any).billing_address, address);
});

test('passes the phone through when one was entered', async () => {
  subscription = makeSubscription({
    default_payment_method: paymentMethod({
      name: 'Ada Lovelace',
      phone: '+33123456789',
      address
    })
  });
  await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
  const params = customersUpdate.mock.calls[0].arguments[1] as any;
  assert.equal(params.phone, '+33123456789');
});

test('skips customer updates when name or address is missing', async () => {
  for (const details of [
    { name: null, phone: '+33123456789', address },
    { name: 'Ada Lovelace', phone: '+33123456789', address: null }
  ]) {
    calls = [];
    customersUpdate.mock.resetCalls();
    subscription = makeSubscription({
      default_payment_method: paymentMethod(details)
    });
    await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
    assert.equal(customersUpdate.mock.callCount(), 0);
    assert.equal(calls.some((c) => c.table === 'users'), false);
  }
});
