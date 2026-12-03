# Rivet workflows and the JOPS catalog

This is the path a residential job takes, from the customer’s request through the final payment, and the catalog step JOPS watches for each one.

JOPS opens a GitHub issue only when a failed log line names a workflow and step in this catalog. A success stays in the Netlify function log. A failed line for any other name is ignored.

The catalog lives in JOPS at `fleet/catalogs/rivet.json`. Rivet writes the lines with `workflowLog` in `netlify/functions/_shared/workflowLog.js`. A failed line is posted to JOPS when `JOPS_URL` and `JOPS_INTAKE_TOKEN` are set on the Netlify site.

## Request

The customer submits the hosted quote form.

| What happens | Catalog | Function |
|---|---|---|
| The request is stored as a booking | `request` / `booking_stored` | `create-booking` |
| The customer receives the request-received email | `request` / `customer_confirmed` | `create-booking` |
| The contractor receives the new-request email | `request` / `contractor_alerted` | `create-booking` |

A failure here means the form errored, the request was not stored, or one of those two emails was not accepted.

## Intake

The system turns the stored booking into a job.

| What happens | Catalog | Function |
|---|---|---|
| The job is created and lands in Needs Review | `intake` / `work_item_created` | `process-handyman-booking` |

A failure here means the request is stored and the job never shows up.

## Estimate

The system researches the job, prices materials, and produces a price for the contractor.

| What happens | Catalog | Function |
|---|---|---|
| AI research finishes and there is a brief for the job | `estimate` / `research_finished` | `process-enrichment-queue` |
| Material pricing finishes and the bill of materials is filled | `estimate` / `materials_priced` | `process-enrichment-queue` |
| The estimate finishes and the contractor has a price | `estimate` / `price_produced` | `re-estimate-job` |

A research or materials task that fails is logged as that step. The price step belongs to re-estimate.

## Review

The contractor opens the job, saves notes, and decides whether to send a quote.

| What happens | Catalog | Function |
|---|---|---|
| The contractor saves notes and the job updates | `review` / `notes_saved` | work detail |

This step is in the catalog and is not logged yet. Saving notes does not wake JOPS.

## Quote email

The contractor sends the estimate to the customer.

| What happens | Catalog | Function |
|---|---|---|
| The customer receives the quote email and the job moves to Quoted | `quote_email` / `email_accepted` | `send-work-item-quote` |

A failure here means the email was not accepted, or the job did not move to Quoted.

## Quote page

The customer opens the link in the email.

| What happens | Catalog | Function |
|---|---|---|
| The page renders and offers Accept Estimate, or Accept & Pay Deposit when a deposit is required | `quote_page` / `page_rendered` | `get-work-item-quote` |

A failure here means the link spins or is blank. While building that page, a deposit reconcile error can also log `deposit` / `deposit_paid` failed even though the page itself was returned.

## Approval

No deposit is required. The customer accepts the estimate.

| What happens | Catalog | Function |
|---|---|---|
| The job leaves Quoted | `approval` / `accepted` | `accept-work-item-quote` |

A failure here means the customer accepted and the job stayed Quoted.

## Deposit

A deposit is required. The customer pays by card.

| What happens | Catalog | Function |
|---|---|---|
| The card succeeds and the job leaves Quoted | `deposit` / `deposit_paid` | `stripe-connect-webhook` |

Stripe metadata `type` is `work_item_deposit`. A throw while confirming that payment is logged as `deposit_paid`. A bad signature, an account update, or any other Stripe event is not given this label.

`accept-work-item-quote` also logs `deposit_paid` as ok when the deposit was already paid.

## Remaining invoice

The job is done. The contractor emails the balance.

| What happens | Catalog | Function |
|---|---|---|
| The invoice email sends, and the amount is the balance after the deposit | `remaining_invoice` / `balance_emailed` | `request-work-item-payment` |

A failure here means the email did not send, or the amount was the full quote after a deposit had already been paid.

## Final payment

The customer pays the remaining balance.

| What happens | Catalog | Function |
|---|---|---|
| The payment is recorded and the job is marked paid | `final_payment` / `billing_paid` | `stripe-connect-webhook` |

This is Stripe metadata `type` `work_item_final_payment`, from a payment intent or a completed checkout. A throw while recording that payment is logged as `billing_paid`. Other webhook failures are not.

## Logged, and not in the catalog

`stripe-monthly-reconcile` logs `monthly_reconcile` / `run_finished`. JOPS does not open an issue for it.
