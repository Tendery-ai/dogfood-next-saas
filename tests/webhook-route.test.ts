import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  manageSubscriptionStatusChange: vi.fn(),
  upsertProductRecord: vi.fn(),
  upsertPriceRecord: vi.fn(),
  deleteProductRecord: vi.fn(),
  deletePriceRecord: vi.fn()
}));

vi.mock('@/utils/stripe/config', () => ({
  stripe: { webhooks: { constructEvent: mocks.constructEvent } }
}));

vi.mock('@/utils/supabase/admin', () => ({
  manageSubscriptionStatusChange: mocks.manageSubscriptionStatusChange,
  upsertProductRecord: mocks.upsertProductRecord,
  upsertPriceRecord: mocks.upsertPriceRecord,
  deleteProductRecord: mocks.deleteProductRecord,
  deletePriceRecord: mocks.deletePriceRecord
}));

import { POST } from '@/app/api/webhooks/route';

const request = (signature?: string) =>
  new Request('http://localhost/api/webhooks', {
    method: 'POST',
    body: '{}',
    headers: signature ? { 'stripe-signature': signature } : {}
  });

const signedEvent = (type: string, object: unknown = {}) =>
  mocks.constructEvent.mockReturnValue({ type, data: { object } });

describe('POST /api/webhooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  });

  it('rejects a request with no signature with 400', async () => {
    const res = await POST(request());
    expect(res.status).toBe(400);
    expect(mocks.constructEvent).not.toHaveBeenCalled();
  });

  it('rejects an invalid signature with 400', async () => {
    mocks.constructEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature');
    });
    const res = await POST(request('t=1,v1=bad'));
    expect(res.status).toBe(400);
  });

  it('acknowledges a signed event we do not track with 200', async () => {
    signedEvent('invoice.paid');
    const res = await POST(request('t=1,v1=good'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(mocks.manageSubscriptionStatusChange).not.toHaveBeenCalled();
  });

  it('handles a tracked event and returns 200', async () => {
    signedEvent('customer.subscription.updated', {
      id: 'sub_1',
      customer: 'cus_1'
    });
    const res = await POST(request('t=1,v1=good'));
    expect(res.status).toBe(200);
    expect(mocks.manageSubscriptionStatusChange).toHaveBeenCalledWith(
      'sub_1',
      'cus_1',
      false
    );
  });

  it('returns 500 when our handler fails, so Stripe retries', async () => {
    signedEvent('customer.subscription.updated', {
      id: 'sub_1',
      customer: 'cus_1'
    });
    mocks.manageSubscriptionStatusChange.mockRejectedValue(
      new Error('database down')
    );
    const res = await POST(request('t=1,v1=good'));
    expect(res.status).toBe(500);
  });
});
