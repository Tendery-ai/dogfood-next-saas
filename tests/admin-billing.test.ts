import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

type Call = { table: string; op: string; args: unknown[]; eq?: unknown[] };

let dbCalls: Call[] = [];
let stripeUpdates: { customer: string; params: any }[] = [];
let subscription: any;
let paymentMethod: any;

// Minimal chainable stand-in for the Supabase query builder.
const fakeSupabase = {
  from: (table: string) => {
    const call: Call = { table, op: '', args: [] };
    const result = { data: { id: 'user-1' }, error: null };
    const chain: any = {
      select: () => chain,
      eq: (...args: unknown[]) => {
        call.eq = args;
        return chain;
      },
      single: async () => result,
      upsert: (...args: unknown[]) => {
        call.op = 'upsert';
        call.args = args;
        dbCalls.push(call);
        return Promise.resolve({ error: null });
      },
      update: (...args: unknown[]) => {
        call.op = 'update';
        call.args = args;
        dbCalls.push(call);
        return chain;
      },
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ error: null, data: null })
    };
    return chain;
  }
};

let manageSubscriptionStatusChange: (
  subscriptionId: string,
  customerId: string,
  createAction?: boolean
) => Promise<void>;

before(async () => {
  const m = mock as any;
  m.module('@supabase/supabase-js', {
    namedExports: { createClient: () => fakeSupabase }
  });
  m.module('@/utils/stripe/config', {
    namedExports: {
      stripe: {
        subscriptions: { retrieve: async () => subscription },
        customers: {
          update: async (customer: string, params: unknown) => {
            stripeUpdates.push({ customer, params });
          }
        }
      }
    }
  });
  ({ manageSubscriptionStatusChange } = await import(
    '@/utils/supabase/admin'
  ));
});

const makeSubscription = (
  lineItemQuantity: number | null | undefined,
  legacyQuantity?: number | null,
  defaultPaymentMethod?: unknown
) => ({
  id: 'sub_1',
  metadata: {},
  status: 'active',
  items: { data: [{ price: { id: 'price_1' }, quantity: lineItemQuantity }] },
  ...(legacyQuantity !== undefined ? { quantity: legacyQuantity } : {}),
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  current_period_start: 1700000000,
  current_period_end: 1702592000,
  created: 1700000000,
  ended_at: null,
  trial_start: null,
  trial_end: null,
  default_payment_method: defaultPaymentMethod
});

const savedQuantity = () => {
  const upsert = dbCalls.find((c) => c.table === 'subscriptions');
  assert.ok(upsert, 'subscription was upserted');
  return (upsert.args[0] as any[])[0].quantity;
};

const makePaymentMethod = (billing_details: any) => ({
  id: 'pm_1',
  type: 'card',
  customer: 'cus_1',
  card: { brand: 'visa', last4: '4242' },
  billing_details
});

const usersUpdate = () => {
  const call = dbCalls.find((c) => c.table === 'users');
  assert.ok(call, 'users row was updated');
  return call.args[0] as any;
};

describe('seat count', () => {
  beforeEach(() => {
    dbCalls = [];
    stripeUpdates = [];
    mock.method(console, 'log', () => {});
  });
  afterEach(() => mock.restoreAll());

  it('reads quantity from the subscription line item', async () => {
    subscription = makeSubscription(5);
    await manageSubscriptionStatusChange('sub_1', 'cus_1');
    assert.equal(savedQuantity(), 5);
  });

  it('prefers the line item over the legacy subscription field', async () => {
    subscription = makeSubscription(5, 2);
    await manageSubscriptionStatusChange('sub_1', 'cus_1');
    assert.equal(savedQuantity(), 5);
  });

  it('keeps a line item quantity of 0 instead of falling back', async () => {
    subscription = makeSubscription(0, 3);
    await manageSubscriptionStatusChange('sub_1', 'cus_1');
    assert.equal(savedQuantity(), 0);
  });

  it('falls back to the legacy subscription quantity', async () => {
    subscription = makeSubscription(undefined, 3);
    await manageSubscriptionStatusChange('sub_1', 'cus_1');
    assert.equal(savedQuantity(), 3);
  });

  it('stores null when neither quantity exists', async () => {
    subscription = makeSubscription(null);
    await manageSubscriptionStatusChange('sub_1', 'cus_1');
    assert.equal(savedQuantity(), null);
  });
});

describe('billing details copy on new subscription', () => {
  beforeEach(() => {
    dbCalls = [];
    stripeUpdates = [];
    mock.method(console, 'log', () => {});
  });
  afterEach(() => mock.restoreAll());

  const run = async (billing_details: any) => {
    paymentMethod = makePaymentMethod(billing_details);
    subscription = makeSubscription(1, undefined, paymentMethod);
    await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
  };
  const address = {
    line1: '1 Main St',
    line2: null,
    city: 'Town',
    state: null,
    postal_code: '12345',
    country: 'US'
  };

  it('saves name and address when phone is missing', async () => {
    await run({ name: 'Ada', phone: null, address });
    assert.deepEqual(stripeUpdates, [
      {
        customer: 'cus_1',
        params: {
          name: 'Ada',
          address: {
            line1: '1 Main St',
            city: 'Town',
            postal_code: '12345',
            country: 'US'
          }
        }
      }
    ]);
    assert.deepEqual(usersUpdate().billing_address, address);
    assert.deepEqual(usersUpdate().payment_method, paymentMethod.card);
  });

  it('saves everything when all three are present', async () => {
    await run({ name: 'Ada', phone: '+15555550123', address });
    assert.equal(stripeUpdates.length, 1);
    assert.equal(stripeUpdates[0].params.name, 'Ada');
    assert.equal(stripeUpdates[0].params.phone, '+15555550123');
    assert.ok(stripeUpdates[0].params.address);
    assert.deepEqual(usersUpdate().billing_address, address);
  });

  it('saves only the phone when name and address are missing', async () => {
    await run({ name: null, phone: '+15555550123', address: null });
    assert.deepEqual(stripeUpdates, [
      { customer: 'cus_1', params: { phone: '+15555550123' } }
    ]);
    assert.equal('billing_address' in usersUpdate(), false);
    assert.deepEqual(usersUpdate().payment_method, paymentMethod.card);
  });

  it('ignores an address object with no values set', async () => {
    await run({
      name: 'Ada',
      phone: null,
      address: { line1: null, city: '', country: null }
    });
    assert.deepEqual(stripeUpdates, [
      { customer: 'cus_1', params: { name: 'Ada' } }
    ]);
    assert.equal('billing_address' in usersUpdate(), false);
  });

  it('skips the Stripe call but still saves the payment method when nothing is present', async () => {
    await run({ name: null, phone: null, address: null });
    assert.deepEqual(stripeUpdates, []);
    assert.deepEqual(usersUpdate().payment_method, paymentMethod.card);
  });
});
