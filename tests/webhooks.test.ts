import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

const constructEvent = mock.fn();
const handlers = {
  upsertProductRecord: mock.fn(async () => {}),
  upsertPriceRecord: mock.fn(async () => {}),
  manageSubscriptionStatusChange: mock.fn(async () => {}),
  deleteProductRecord: mock.fn(async () => {}),
  deletePriceRecord: mock.fn(async () => {})
};

mock.module('@/utils/stripe/config', {
  namedExports: { stripe: { webhooks: { constructEvent } } }
});
mock.module('@/utils/supabase/admin', { namedExports: handlers });

const { POST } = await import('@/app/api/webhooks/route');

const request = (headers: Record<string, string> = { 'stripe-signature': 'sig' }) =>
  new Request('http://localhost/api/webhooks', {
    method: 'POST',
    body: '{}',
    headers
  });

beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  constructEvent.mock.resetCalls();
  constructEvent.mock.mockImplementation(() => {
    throw new Error('unexpected constructEvent call');
  });
  for (const handler of Object.values(handlers)) {
    handler.mock.resetCalls();
    handler.mock.mockImplementation(async () => {});
  }
  mock.method(console, 'log', () => {});
});

const calledHandlers = () =>
  Object.values(handlers).reduce((n, h) => n + h.mock.callCount(), 0);

test('missing signature header returns 400', async () => {
  const res = await POST(request({}));
  assert.equal(res.status, 400);
  assert.equal(constructEvent.mock.callCount(), 0);
});

test('missing webhook secret returns 400', async () => {
  delete process.env.STRIPE_WEBHOOK_SECRET;
  const res = await POST(request());
  assert.equal(res.status, 400);
  assert.equal(calledHandlers(), 0);
});

test('invalid signature returns 400 and runs no handler', async () => {
  constructEvent.mock.mockImplementation(() => {
    throw new Error('bad signature');
  });
  const res = await POST(request());
  assert.equal(res.status, 400);
  assert.equal(calledHandlers(), 0);
});

test('valid but untracked event returns 200 { received: true }', async () => {
  constructEvent.mock.mockImplementation(() => ({
    type: 'invoice.paid',
    data: { object: {} }
  }));
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(calledHandlers(), 0);
});

test('tracked event is handled and returns 200 { received: true }', async () => {
  constructEvent.mock.mockImplementation(() => ({
    type: 'product.created',
    data: { object: { id: 'prod_1' } }
  }));
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(handlers.upsertProductRecord.mock.callCount(), 1);
});

test('database write failure returns retryable 500', async () => {
  constructEvent.mock.mockImplementation(() => ({
    type: 'product.created',
    data: { object: { id: 'prod_1' } }
  }));
  handlers.upsertProductRecord.mock.mockImplementation(async () => {
    throw new Error('Product insert/update failed: db down');
  });
  const res = await POST(request());
  assert.equal(res.status, 500);
});
