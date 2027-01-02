'use strict';

const { escapeHtml, sanitizeReportUrl, redactSecrets } = require('./safetyGuard');

function buildJsonReport(run) {
  const scores = run.scores || {};
  const catalog = run.catalogSnapshot || {};
  const browser = run.browserResults || {};
  const aiStats = run.openRouterStats || {};
  const results = Array.isArray(run.results) ? run.results : [];

  const failedBrowser = (browser.checks || []).filter(c => c.status === 'failed' || c.status === 'warning');
  const failedRules = (catalog.checks || []).filter(c => c.status === 'failed' || c.status === 'warning');
  const abandoned = results.filter(r => r.decision === 'would_abandon');

  return {
    reportVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    disclaimer: 'GRAHAK AI outputs combine real read-only HTTP/business-rule checks with AI/deterministic persona simulations. Simulated metrics are NOT verified real customer opinions or live conversion rates.',
    executiveSummary: {
      runId: run.runId,
      label: run.label,
      status: run.status,
      mode: run.mode,
      seed: run.seed,
      readOnlyEnforced: true,
      targetUrl: run.targetUrl,
      apiBaseUrl: run.apiBaseUrl,
      personasGenerated: (run.personas || []).length,
      personasSimulated: results.length,
      overallUxScore: scores.overall?.overallUxScore ?? 0,
      simulatedPurchaseIntention: scores.overall?.simulatedPurchaseIntention ?? 0,
      decisions: scores.decisions || { would_purchase: 0, hesitant: 0, would_abandon: 0 }
    },
    productionSafety: {
      readOnlyEnforced: true,
      mutationsExecuted: 0,
      realCustomerAccountsCreated: 0,
      realOrdersCreated: 0,
      paymentsAttempted: 0
    },
    scores,
    browserTestResults: {
      driver: browser.driver || 'not_run',
      executed: Boolean(browser.executed),
      summary: browser.summary || {},
      checks: browser.checks || [],
      consoleErrors: browser.consoleErrors || [],
      failedRequests: browser.failedRequests || [],
      mobileIssues: browser.mobileIssues || [],
      screenshots: browser.screenshots || []
    },
    businessRuleVerification: {
      catalogSource: catalog.source || 'not_run',
      productCount: catalog.productCount || 0,
      checks: catalog.checks || [],
      findings: catalog.findings || [],
      catalogStats: catalog.catalogStats || {}
    },
    failedScenarios: {
      browserIssues: failedBrowser,
      businessRuleWarnings: failedRules,
      abandonedPersonas: abandoned.slice(0, 30).map(p => ({
        customerId: p.customerId,
        name: p.name,
        segment: p.segment,
        locality: p.locality,
        reason: p.abandonmentReason,
        objections: p.objections
      }))
    },
    openRouterUsage: {
      requestsSent: aiStats.requestsSent || 0,
      cacheHits: aiStats.cacheHits || 0,
      fallbacksUsed: aiStats.fallbacksUsed || 0,
      errorsCount: aiStats.errorsCount || 0,
      promptTokens: aiStats.promptTokens || 0,
      completionTokens: aiStats.completionTokens || 0,
      totalTokens: aiStats.totalTokens || 0,
      modelsUsed: aiStats.modelsUsed || [],
      errors: (aiStats.errors || []).map(e => ({ at: e.at, message: redactSecrets(e.message) }))
    },
    commonObjections: scores.commonObjections || [],
    improvementOpportunities: scores.improvementOpportunities || [],
    personaResults: results
  };
}

function buildHtmlReport(run) {
  const report = buildJsonReport(run);
  const overall = report.scores.overall || {};
  const decisions = report.executiveSummary.decisions || {};
  const safeTarget = sanitizeReportUrl(report.executiveSummary.targetUrl);

  const segmentRows = (report.scores.segmentScores || []).map(s => `
    <tr>
      <td>${escapeHtml(s.label)}</td>
      <td>${escapeHtml(s.count)}</td>
      <td>${escapeHtml(s.overallUxScore)}</td>
      <td>${escapeHtml(s.pricingClarityScore)}</td>
      <td>${escapeHtml(s.deliveryInfoScore)}</td>
      <td>${escapeHtml(s.simulatedPurchaseIntention)}%</td>
      <td>${escapeHtml(s.wouldPurchaseCount)} / ${escapeHtml(s.hesitantCount)} / ${escapeHtml(s.wouldAbandonCount)}</td>
    </tr>`).join('');

  const ruleRows = (report.businessRuleVerification.checks || []).map(c => `
    <tr>
      <td><code>${escapeHtml(c.id)}</code></td>
      <td>${escapeHtml(c.title)}</td>
      <td><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
      <td>${escapeHtml(c.note || c.details || '')}</td>
    </tr>`).join('');

  const browserRows = (report.browserTestResults.checks || []).map(c => `
    <tr>
      <td><code>${escapeHtml(c.id)}</code></td>
      <td>${escapeHtml(c.title)}</td>
      <td><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
      <td>${escapeHtml(c.details || '')}</td>
    </tr>`).join('');

  const objectionItems = (report.commonObjections || []).slice(0, 10)
    .map(o => `<li><strong>${escapeHtml(o.count)} (${escapeHtml(o.percentage)}%)</strong> — ${escapeHtml(o.text)}</li>`)
    .join('');

  const recItems = (report.improvementOpportunities || []).slice(0, 10)
    .map(r => `<li><span class="badge badge-${escapeHtml(r.priority)}">${escapeHtml(r.priority)}</span> ${escapeHtml(r.text)}</li>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>GRAHAK AI Report — ${escapeHtml(report.executiveSummary.runId)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #080d1a; color: #e2e8f0; margin: 0; padding: 24px; line-height: 1.5; }
  .container { max-width: 1120px; margin: 0 auto; }
  .header { background: linear-gradient(135deg, #0f172a, #1e1b4b); border: 1px solid #1e293b; border-radius: 14px; padding: 24px; margin-bottom: 20px; }
  h1 { margin: 0 0 6px; font-size: 24px; color: #ffffff; }
  h2 { margin: 0 0 12px; font-size: 16px; color: #a7f3d0; }
  .meta { font-size: 13px; color: #94a3b8; }
  .notice { background: #1e293b; border-left: 4px solid #8b5cf6; padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; font-size: 13px; color: #cbd5e1; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 16px; }
  .kpi { font-size: 28px; font-weight: 700; color: #34d399; margin-top: 4px; }
  .kpi.purple { color: #a78bfa; }
  .label { font-size: 12px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }
  section { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 20px; margin-bottom: 18px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border-bottom: 1px solid #1e293b; padding: 9px 10px; text-align: left; vertical-align: top; }
  th { color: #94a3b8; font-weight: 600; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: uppercase; }
  .badge-passed { background: #064e3b; color: #6ee7b7; }
  .badge-warning, .badge-medium { background: #451a03; color: #fcd34d; }
  .badge-failed, .badge-high, .badge-critical { background: #450a0a; color: #fca5a5; }
  .badge-not_run, .badge-low { background: #1e293b; color: #cbd5e1; }
  ul { margin: 0; padding-left: 18px; font-size: 13px; }
  li { margin-bottom: 6px; }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>GRAHAK AI — Customer Simulation Report</h1>
    <div class="meta">
      Run: <strong>${escapeHtml(report.executiveSummary.runId)}</strong> ·
      Status: <strong>${escapeHtml(report.executiveSummary.status)}</strong> ·
      Mode: <strong>${escapeHtml(report.executiveSummary.mode)}</strong> ·
      Seed: <strong>${escapeHtml(report.executiveSummary.seed)}</strong> ·
      Read-Only: <strong>ENFORCED</strong> ·
      Target: ${safeTarget ? `<a href="${safeTarget}" style="color:#6ee7b7">${escapeHtml(report.executiveSummary.targetUrl)}</a>` : escapeHtml(report.executiveSummary.targetUrl)}
    </div>
  </div>
  <div class="notice">${escapeHtml(report.disclaimer)}</div>
  <div class="grid">
    <div class="card"><div class="label">Overall UX (Est.)</div><div class="kpi">${escapeHtml(overall.overallUxScore ?? 0)}</div></div>
    <div class="card"><div class="label">Personas Simulated</div><div class="kpi">${escapeHtml(report.executiveSummary.personasSimulated)} / ${escapeHtml(report.executiveSummary.personasGenerated)}</div></div>
    <div class="card"><div class="label">Simulated Purchase Intent</div><div class="kpi purple">${escapeHtml(overall.simulatedPurchaseIntention ?? 0)}%</div></div>
    <div class="card"><div class="label">Buy / Hesitant / Abandon</div><div class="kpi" style="font-size:20px">${escapeHtml(decisions.would_purchase || 0)} / ${escapeHtml(decisions.hesitant || 0)} / ${escapeHtml(decisions.would_abandon || 0)}</div></div>
  </div>
  <section>
    <h2>Segment Scores (Simulated Estimates)</h2>
    <table>
      <thead><tr><th>Segment</th><th>Count</th><th>UX</th><th>Pricing</th><th>Delivery</th><th>Sim. Intent</th><th>Buy / Hes / Abn</th></tr></thead>
      <tbody>${segmentRows || '<tr><td colspan="7">No segment results</td></tr>'}</tbody>
    </table>
  </section>
  <section>
    <h2>Verified Business Rule Checks</h2>
    <table>
      <thead><tr><th>ID</th><th>Check</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>${ruleRows || '<tr><td colspan="4">No checks recorded</td></tr>'}</tbody>
    </table>
  </section>
  <section>
    <h2>Browser / HTTP Inspection Results (${escapeHtml(report.browserTestResults.driver)})</h2>
    <table>
      <thead><tr><th>ID</th><th>Check</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>${browserRows || '<tr><td colspan="4">No browser checks recorded</td></tr>'}</tbody>
    </table>
  </section>
  <section>
    <h2>Top Simulated Customer Objections</h2>
    <ul>${objectionItems || '<li>No objections recorded</li>'}</ul>
  </section>
  <section>
    <h2>Improvement Opportunities</h2>
    <ul>${recItems || '<li>No recommendations recorded</li>'}</ul>
  </section>
  <section>
    <h2>OpenRouter Usage &amp; Safety Telemetry</h2>
    <p class="meta">Requests: ${escapeHtml(report.openRouterUsage.requestsSent)} · Cache hits: ${escapeHtml(report.openRouterUsage.cacheHits)} · Fallbacks: ${escapeHtml(report.openRouterUsage.fallbacksUsed)} · Total tokens: ${escapeHtml(report.openRouterUsage.totalTokens)} · Production mutations executed: <strong>0</strong></p>
  </section>
</div>
</body>
</html>`;
}

module.exports = {
  buildJsonReport,
  buildHtmlReport
};
