#!/usr/bin/env node
/**
 * Post-deployment health verification & automated rollback utility.
 *
 * Probes `/api/health/live` and `/api/health/ready` with retries. If readiness fails
 * and `--rollback-on-failure` (or AUTO_ROLLBACK_ON_FAILURE=true) is set, automatically
 * rolls back via Render REST API (RENDER_API_KEY + RENDER_SERVICE_ID) or ROLLBACK_WEBHOOK_URL
 * and notifies ALERT_WEBHOOK_URL.
 */

const DEFAULT_BASE_URL = (process.env.DEPLOY_HEALTH_BASE_URL || 'https://ganeshtrades1.onrender.com').replace(/\/+$/, '');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: res.status, ok: res.ok, body: json };
  } finally {
    clearTimeout(timer);
  }
}

async function probeServiceHealth({
  baseUrl = DEFAULT_BASE_URL,
  attempts = Number(process.env.HEALTH_CHECK_ATTEMPTS) || 6,
  intervalMs = Number(process.env.HEALTH_CHECK_INTERVAL_MS) || 5000,
  timeoutMs = Number(process.env.HEALTH_CHECK_TIMEOUT_MS) || 8000,
  fetchImpl = globalThis.fetch
} = {}) {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const errors = [];

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const live = await fetchWithTimeout(`${normalizedBase}/api/health/live`, {}, timeoutMs, fetchImpl);
      if (live.status !== 200 || live.body?.status !== 'alive') {
        throw new Error(`/api/health/live failed (${live.status})`);
      }

      const ready = await fetchWithTimeout(`${normalizedBase}/api/health/ready`, {}, timeoutMs, fetchImpl);
      if (ready.status !== 200 || ready.body?.status !== 'ready' || ready.body?.database !== 'connected') {
        throw new Error(`/api/health/ready failed (${ready.status}, status=${ready.body?.status}, db=${ready.body?.database})`);
      }

      return {
        healthy: true,
        attempt,
        live: live.body,
        ready: ready.body
      };
    } catch (err) {
      errors.push(`Attempt ${attempt}/${attempts}: ${err.message}`);
      if (attempt < attempts) {
        await sleep(intervalMs);
      }
    }
  }

  return {
    healthy: false,
    attempts,
    errors
  };
}

async function triggerAutomatedRollback({
  reason = 'Post-deployment health check failed',
  renderApiKey = process.env.RENDER_API_KEY,
  renderServiceId = process.env.RENDER_SERVICE_ID,
  rollbackWebhookUrl = process.env.ROLLBACK_WEBHOOK_URL,
  alertWebhookUrl = process.env.ALERT_WEBHOOK_URL,
  fetchImpl = globalThis.fetch
} = {}) {
  const actions = [];

  if (renderApiKey && renderServiceId) {
    const headers = {
      Authorization: `Bearer ${renderApiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };

    const deploysRes = await fetchWithTimeout(
      `https://api.render.com/v1/services/${encodeURIComponent(renderServiceId)}/deploys?limit=10`,
      { headers },
      10000,
      fetchImpl
    );

    if (!deploysRes.ok || !Array.isArray(deploysRes.body)) {
      throw new Error(`Unable to fetch Render deploy history (${deploysRes.status})`);
    }

    // Find the latest previous deactivated (known-good) deploy to roll back to
    const deploys = deploysRes.body.map((item) => item.deploy || item);
    const previousHealthy = deploys.find((d) => d.status === 'deactivated');

    if (!previousHealthy?.id) {
      throw new Error('No previous deactivated Render deploy found for rollback');
    }

    const rollbackRes = await fetchWithTimeout(
      `https://api.render.com/v1/services/${encodeURIComponent(renderServiceId)}/rollback`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ deployId: previousHealthy.id })
      },
      10000,
      fetchImpl
    );

    if (!rollbackRes.ok) {
      throw new Error(`Render rollback API failed (${rollbackRes.status})`);
    }

    actions.push({
      provider: 'render',
      rolledBackToDeployId: previousHealthy.id,
      status: rollbackRes.status
    });
  } else if (rollbackWebhookUrl) {
    const hookRes = await fetchWithTimeout(
      rollbackWebhookUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'deploy_rollback', reason, timestamp: new Date().toISOString() })
      },
      10000,
      fetchImpl
    );
    if (!hookRes.ok) {
      throw new Error(`Rollback webhook failed (${hookRes.status})`);
    }
    actions.push({ provider: 'webhook', status: hookRes.status });
  } else {
    actions.push({ provider: 'none', skipped: true, reason: 'RENDER_API_KEY/RENDER_SERVICE_ID or ROLLBACK_WEBHOOK_URL not configured' });
  }

  if (alertWebhookUrl) {
    await fetchWithTimeout(
      alertWebhookUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'deployment_rollback_triggered',
          reason,
          actions,
          timestamp: new Date().toISOString()
        })
      },
      5000,
      fetchImpl
    ).catch(() => {});
  }

  return { triggered: true, reason, actions };
}

async function runCli() {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };
  const baseUrl = getArg('--url', DEFAULT_BASE_URL);
  const shouldRollback = args.includes('--rollback-on-failure') || process.env.AUTO_ROLLBACK_ON_FAILURE === 'true';

  const result = await probeServiceHealth({ baseUrl });
  if (result.healthy) {
    console.log(JSON.stringify({ ok: true, baseUrl, attempt: result.attempt, db: result.ready.database }));
    process.exit(0);
  }

  console.error(JSON.stringify({ ok: false, baseUrl, errors: result.errors }));
  if (shouldRollback) {
    try {
      const rb = await triggerAutomatedRollback({
        reason: `Health check failed for ${baseUrl}: ${result.errors[result.errors.length - 1] || 'unhealthy'}`
      });
      console.error(JSON.stringify({ rollback: rb }));
    } catch (rbErr) {
      console.error(JSON.stringify({ rollbackError: rbErr.message }));
    }
  }
  process.exit(1);
}

if (require.main === module) {
  runCli();
}

module.exports = {
  probeServiceHealth,
  triggerAutomatedRollback,
  fetchWithTimeout
};
