/**
 * One JSON line per catalog step. A failed line is posted to JOPS
 * when JOPS_URL and JOPS_INTAKE_TOKEN are set. Logging never throws.
 */
export function workflowLog(fields) {
  try {
    const line = {
      jops: true,
      app_id: 'rivet',
      workflow: fields.workflow,
      step: fields.step,
      outcome: fields.outcome,
      workItemId: fields.workItemId ?? null,
      businessId: fields.businessId ?? null,
      userId: fields.userId ?? null,
      email: fields.email ?? null,
      error: fields.error ? String(fields.error.message || fields.error) : null,
    };
    console.log(JSON.stringify(line));
    const url = process.env.JOPS_URL;
    const token = process.env.JOPS_INTAKE_TOKEN;
    if (url && token && fields.outcome === 'failed') {
      fetch(`${String(url).replace(/\/$/, '')}/alerts/log`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(line),
      }).then(response => {
        if (!response.ok) console.error(`jops intake rejected ${response.status}`);
      }).catch(err => {
        console.error(`jops intake failed ${err && err.message ? err.message : err}`);
      });
    }
  } catch {
    // A log failure must not change the response the customer gets.
  }
}
