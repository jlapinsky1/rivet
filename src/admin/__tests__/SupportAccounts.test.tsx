/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SupportAccounts } from '../SupportAccounts';

const account = {
  businessId: 'a0000000-0000-0000-0000-000000000001',
  businessName: 'Mason Home Services',
  slug: 'mason',
  vertical: 'handyman',
  createdAt: '2026-03-01T00:00:00Z',
  ownerEmail: 'mason@shop.test',
  ownerName: 'Mason',
};

describe('customer account screen', () => {
  it('shows the account and an open action', () => {
    const html = renderToStaticMarkup(
      <SupportAccounts
        accounts={[account]}
        currentBusinessId={null}
        openingId={null}
        error={null}
        onOpen={() => {}}
      />,
    );
    expect(html).toContain('Mason Home Services');
    expect(html).toContain('mason@shop.test');
    expect(html).toContain('Open');
  });

  it('marks the account you are already in', () => {
    const html = renderToStaticMarkup(
      <SupportAccounts
        accounts={[account]}
        currentBusinessId={account.businessId}
        openingId={null}
        error={null}
        onOpen={() => {}}
      />,
    );
    expect(html).toContain('This account');
    expect(html).toContain('disabled');
  });
});
