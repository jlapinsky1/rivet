import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';
import { workflowLog } from './_shared/workflowLog.js';

/**
 * Monthly reconciliation: enforce $99 minimum platform fee.
 *
 * Runs on the 1st of each month at 6:00 AM UTC.
 * For each connected Stripe account:
 *   1. Tally application fees collected in the previous month
 *   2. If fees < $99, create a Stripe Invoice for the difference
 *   3. Stripe emails the invoice automatically; contractor pays it
 *
 * The net effect: each contractor pays max($99, their 1% fees).
 *
 * Can also be triggered manually: POST /api/stripe-monthly-reconcile
 * with { "month": "2026-11" } and Authorization: Bearer <INTERNAL_SERVICE_KEY>
 */
export default async function handler(req) {
  // Allow scheduled invocation (GET from Netlify scheduler) or manual POST with service key
  if (req.method === 'POST') {
    const authHeader = req.headers.get('authorization') || '';
    const serviceKey = process.env.INTERNAL_SERVICE_KEY;
    if (!serviceKey || authHeader !== `Bearer ${serviceKey}`) {
      return errorResponse('Unauthorized', 401);
    }
  }

  const { secretKey } = getStripeMode();
  if (!secretKey) return errorResponse('Stripe not configured', 500);

  try {
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);
    const supabase = getServiceClient();

    // Determine billing period (previous month)
    let targetMonth;
    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      targetMonth = body.month; // e.g. "2026-11"
    }

    const now = new Date();
    const periodEnd = targetMonth
      ? new Date(`${targetMonth}-01T00:00:00Z`)
      : new Date(now.getFullYear(), now.getMonth(), 1); // 1st of current month
    const periodStart = new Date(periodEnd);
    periodStart.setMonth(periodStart.getMonth() - 1); // 1st of previous month

    const periodLabel = `${periodStart.getFullYear()}-${String(periodStart.getMonth() + 1).padStart(2, '0')}`;
    const minimumFeeCents = 9900; // $99.00

    // Get all businesses with active Stripe Connect
    const { data: businesses } = await supabase
      .from('businesses')
      .select('id, name, settings')
      .not('settings->>stripeAccountId', 'is', null);

    if (!businesses?.length) {
      workflowLog({ workflow: 'monthly_reconcile', step: 'run_finished', outcome: 'ok' });
      return jsonResponse({ message: 'No connected accounts', period: periodLabel });
    }

    const results = [];

    for (const biz of businesses) {
      const settings = biz.settings || {};
      const accountId = settings.stripeAccountId;
      if (!accountId || !settings.stripeEnabled) continue;

      try {
        // Tally application fees for this connected account in the billing period
        let totalFeeCents = 0;
        let hasMore = true;
        let startingAfter;

        while (hasMore) {
          const params = {
            created: {
              gte: Math.floor(periodStart.getTime() / 1000),
              lt: Math.floor(periodEnd.getTime() / 1000),
            },
            limit: 100,
          };
          if (startingAfter) params.starting_after = startingAfter;

          const fees = await stripe.applicationFees.list(params);

          for (const fee of fees.data) {
            if (fee.account === accountId) {
              totalFeeCents += fee.amount;
            }
          }

          hasMore = fees.has_more;
          if (fees.data.length) {
            startingAfter = fees.data[fees.data.length - 1].id;
          }
        }

        const result = {
          businessId: biz.id,
          businessName: biz.name,
          accountId,
          period: periodLabel,
          appFeesCollected: totalFeeCents / 100,
          minimumFee: minimumFeeCents / 100,
        };

        if (totalFeeCents >= minimumFeeCents) {
          // 1% fees exceed $99 minimum - no additional charge
          result.action = 'none';
          result.note = '1% fees met or exceeded $99 minimum';
        } else {
          // Need to invoice for the difference
          const differenceCents = minimumFeeCents - totalFeeCents;
          result.difference = differenceCents / 100;

          // Ensure platform Customer exists for this connected account
          let customerId = settings.platformCustomerId;
          if (!customerId) {
            const customer = await stripe.customers.create({
              email: settings.email || `business-${biz.id}@platform.rivet`,
              name: biz.name || 'Rivet Contractor',
              metadata: {
                business_id: biz.id,
                stripe_account_id: accountId,
              },
            });
            customerId = customer.id;
            settings.platformCustomerId = customerId;
            await supabase
              .from('businesses')
              .update({ settings })
              .eq('id', biz.id);
          }

          // Check if we already invoiced this period (idempotent)
          const existing = await stripe.invoices.list({
            customer: customerId,
            limit: 5,
          });
          const alreadyInvoiced = existing.data.some(
            inv => inv.metadata?.period === periodLabel && inv.metadata?.type === 'platform_minimum'
          );

          if (alreadyInvoiced) {
            result.action = 'already_invoiced';
          } else {
            // Create invoice line item
            await stripe.invoiceItems.create({
              customer: customerId,
              amount: differenceCents,
              currency: 'usd',
              description: `Rivet platform fee adjustment (${periodLabel}) - $99 minimum less $${(totalFeeCents / 100).toFixed(2)} in transaction fees`,
            });

            // Create and send the invoice
            const invoice = await stripe.invoices.create({
              customer: customerId,
              auto_advance: true, // auto-finalize and send
              collection_method: 'send_invoice',
              days_until_due: 7,
              metadata: {
                period: periodLabel,
                type: 'platform_minimum',
                business_id: biz.id,
                app_fees_collected: String(totalFeeCents),
              },
            });

            await stripe.invoices.sendInvoice(invoice.id);

            result.action = 'invoiced';
            result.invoiceId = invoice.id;
            result.invoiceAmount = differenceCents / 100;
          }
        }

        results.push(result);
      } catch (e) {
        results.push({
          businessId: biz.id,
          businessName: biz.name,
          error: e.message,
        });
      }
    }

    const failed = results.filter(row => row.error);
    if (failed.length) {
      for (const row of failed) {
        workflowLog({
          workflow: 'monthly_reconcile', step: 'run_finished', outcome: 'failed',
          businessId: row.businessId, error: row.error,
        });
      }
    } else {
      workflowLog({ workflow: 'monthly_reconcile', step: 'run_finished', outcome: 'ok' });
    }
    return jsonResponse({
      period: periodLabel,
      processed: results.length,
      results,
    });
  } catch (e) {
    console.error('stripe-monthly-reconcile error:', e);
    workflowLog({ workflow: 'monthly_reconcile', step: 'run_finished', outcome: 'failed', error: e });
    return errorResponse(e.message || 'Reconciliation failed', 500);
  }
}

export const config = {
  schedule: '0 6 1 * *', // 1st of every month at 6 AM UTC
};
