import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

const calls: string[] = [];
let constructEvent: (body: string, sig: string, secret: string) => any;
let upsertProductRecord: (product: unknown) => Promise<void>;

const record = (name: string) => async () => {
  calls.push(name);
};

let POST: (req: Request) => Promise<Response>;

before(async () => {
  const m = mock as any;
  m.module('@/utils/stripe/config', {
    namedExports: {
      stripe: {
        webhooks: {
          constructEvent: (...args: [string, string, string]) =>
            constructEvent(...args)
        }
      }
    }
  });
  m.module('@/utils/supabase/admin', {
    namedExports: {
      upsertProductRecord: (p: unknown) => upsertProductRecord(p),
      upsertPriceRecord: record('upsertPriceRecord'),
      deleteProductRecord: record('deleteProductRecord'),
      deletePriceRecord: record('deletePriceRecord'),
      manageSubscriptionStatusChange: record('manageSubscriptionStatusChange')
    }
  });
  ({ POST } = await import('@/app/api/webhooks/route'));
});

const request = (withSignature = true) =>
  new Request('http://localhost/api/webhooks', {
    method: 'POST',
    body: '{}',
    headers: withSignature ? { 'stripe-signature': 'sig' } : {}
  });

describe('POST /api/webhooks', () => {
  beforeEach(() => {
    calls.length = 0;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
    upsertProductRecord = record('upsertProductRecord');
    mock.method(console, 'log', () => {});
  });
  afterEach(() => mock.restoreAll());

  it('rejects an invalid signature with 400', async () => {
    constructEvent = () => {
      throw new Error('No signatures found matching the expected signature');
    };
    const res = await POST(request());
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });

  it('rejects a missing signature header with 400', async () => {
    constructEvent = () => assert.fail('constructEvent must not be called');
    const res = await POST(request(false));
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });

  it('acknowledges unhandled event types with 2xx and runs no handler', async () => {
    constructEvent = () => ({ type: 'invoice.created', data: { object: {} } });
    const res = await POST(request());
    assert.equal(res.status, 200);
    assert.equal((await res.json()).received, true);
    assert.deepEqual(calls, []);
  });

  it('acknowledges handled events with 200', async () => {
    constructEvent = () => ({ type: 'product.created', data: { object: {} } });
    const res = await POST(request());
    assert.equal(res.status, 200);
    assert.deepEqual(calls, ['upsertProductRecord']);
  });

  it('does not process non-subscription checkout sessions but returns 200', async () => {
    constructEvent = () => ({
      type: 'checkout.session.completed',
      data: { object: { mode: 'payment' } }
    });
    const res = await POST(request());
    assert.equal(res.status, 200);
    assert.deepEqual(calls, []);
  });

  it('returns 500 when a handler fails so Stripe retries', async () => {
    constructEvent = () => ({ type: 'product.created', data: { object: {} } });
    upsertProductRecord = async () => {
      throw new Error('db down');
    };
    const res = await POST(request());
    assert.equal(res.status, 500);
  });
});
