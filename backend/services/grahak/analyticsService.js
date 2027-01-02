'use strict';

function getAnalyticsConfig() {
  const clarityProjectId = String(process.env.VITE_CLARITY_PROJECT_ID || process.env.CLARITY_PROJECT_ID || '').trim();
  const clarityEnabled = /^[a-zA-Z0-9]{6,20}$/.test(clarityProjectId);

  return {
    provider: 'microsoft_clarity',
    configured: clarityEnabled,
    // Do not expose raw secrets; Clarity project ID is a public snippet tag when configured.
    projectIdPresent: clarityEnabled,
    setupUrl: 'https://clarity.microsoft.com/',
    piiMaskingRequired: true,
    sendCustomerDataToOpenRouter: false,
    realVisitorDataSeparatedFromSimulations: true,
    guidePath: 'docs/CLARITY_SETUP.md',
    note: clarityEnabled
      ? 'Microsoft Clarity project ID detected. Real visitor analytics remain strictly separated from GRAHAK AI simulated personas.'
      : 'Optional Microsoft Clarity is not yet configured. See docs/CLARITY_SETUP.md for privacy-safe setup instructions.'
  };
}

module.exports = {
  getAnalyticsConfig
};
