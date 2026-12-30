const CASHFREE_SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

let sdkLoadPromise = null;
const instanceCache = new Map();

export function normalizeCashfreeMode(mode) {
  return String(mode || '').toLowerCase() === 'production' ? 'production' : 'sandbox';
}

export function loadCashfreeSdk() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Cashfree SDK requires a browser environment'));
  }
  if (typeof window.Cashfree === 'function') {
    return Promise.resolve(window.Cashfree);
  }
  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector(`script[src="${CASHFREE_SDK_URL}"]`);
    if (existingScript) {
      if (typeof window.Cashfree === 'function') {
        resolve(window.Cashfree);
        return;
      }
      existingScript.addEventListener('load', () => {
        if (typeof window.Cashfree === 'function') resolve(window.Cashfree);
        else reject(new Error('Cashfree SDK failed to initialize'));
      });
      existingScript.addEventListener('error', () => {
        sdkLoadPromise = null;
        reject(new Error('Failed to load Cashfree checkout script'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = CASHFREE_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.Cashfree === 'function') {
        resolve(window.Cashfree);
      } else {
        sdkLoadPromise = null;
        reject(new Error('Cashfree SDK did not expose global Cashfree'));
      }
    };
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(new Error('Failed to load Cashfree checkout script'));
    };
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

/**
 * Initializes Cashfree JS v3 ONCE per mode and reuses the instance across checkouts.
 */
export async function getCashfreeInstance(mode = 'sandbox') {
  const normalizedMode = normalizeCashfreeMode(mode);
  if (instanceCache.has(normalizedMode)) {
    return instanceCache.get(normalizedMode);
  }

  const CashfreeCtor = await loadCashfreeSdk();
  const instance = CashfreeCtor({ mode: normalizedMode });
  instanceCache.set(normalizedMode, instance);
  return instance;
}

export async function openCashfreeCheckout({ paymentSessionId, mode = 'sandbox', redirectTarget = '_modal' }) {
  if (!paymentSessionId) {
    throw new Error('Missing Cashfree paymentSessionId');
  }
  const cashfree = await getCashfreeInstance(mode);
  return cashfree.checkout({
    paymentSessionId,
    redirectTarget
  });
}

export function resetCashfreeCacheForTests() {
  sdkLoadPromise = null;
  instanceCache.clear();
}
