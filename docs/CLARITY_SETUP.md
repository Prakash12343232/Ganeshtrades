# Optional Microsoft Clarity Setup (Real Visitor Analytics)

Microsoft Clarity is **optional** and strictly separate from **GRAHAK AI** simulated personas. Never send real customer personal information or Clarity session data to OpenRouter.

## 1. Create a Clarity Project
1. Visit https://clarity.microsoft.com/ and sign in.
2. Create a new project for **Ganesh Trades** (`https://ganeshtrades.vercel.app`).
3. Copy the alphanumeric **Project ID** from **Settings → Overview**.

## 2. Configure Privacy & PII Masking (Required)
Before enabling Clarity on production:
1. In **Settings → Masking**, select **Strict** (or Balanced + mask all form inputs, phone numbers, emails, addresses, and Khata balances).
2. Ensure `/admin/*`, `/worker/*`, `/profile`, `/orders/*`, and `/login` are excluded or masked.
3. Gate Clarity loading behind existing user cookie consent (`frontend/src/components/common/CookieConsent.jsx`).

## 3. Environment Variable
Add to Vercel (frontend) or Render (optional status indicator):
```env
VITE_CLARITY_PROJECT_ID=your_project_id_here
```

## 4. Adding the Tracking Script (Only After Approval)
Load dynamically inside an effect only when cookie consent is granted and `import.meta.env.VITE_CLARITY_PROJECT_ID` is set:
```js
(function(c,l,a,r,i,t,y){
  c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
  t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
  y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
})(window, document, "clarity", "script", import.meta.env.VITE_CLARITY_PROJECT_ID);
```

## 5. Verifying Tracking
- Open the live site with cookie consent accepted.
- Confirm network requests go to `https://www.clarity.ms/tag/...`.
- Within 30–60 minutes, confirm **Recordings** and **Heatmaps** appear in the Clarity dashboard.

## 6. What to Review in Clarity
- **Session recordings:** Watch real mobile checkout drops on `/products`, `/cart`, and address entry.
- **Heatmaps:** Check scroll depth and tap distribution on 250g/500g/1kg weight selectors.
- **Rage clicks:** Identify non-responsive buttons or confusing disabled states.
- **Abandonment patterns:** Compare real visitor drop-off pages against GRAHAK AI's simulated friction points — keeping the two datasets clearly separate.
