import axios from 'axios';

const rawBaseURL = import.meta.env.VITE_API_URL || '/api';
const baseURL = rawBaseURL.endsWith('/') ? rawBaseURL.slice(0, -1) : rawBaseURL;

const API = axios.create({
  baseURL,
  withCredentials: true,
  timeout: Number(import.meta.env.VITE_API_TIMEOUT_MS) || 15000
});

const SESSION_HINT_KEY = 'gt_has_session';

const safeStorageGet = (storage, key) => {
  try { return storage.getItem(key); } catch { return null; }
};

const safeStorageSet = (storage, key, value) => {
  try { storage.setItem(key, value); } catch { /* ignore storage restrictions */ }
};

const safeStorageRemove = (storage, key) => {
  try { storage.removeItem(key); } catch { /* ignore storage restrictions */ }
};

const getStoredToken = () => {
  const token = safeStorageGet(sessionStorage, 'gt_token');
  if (safeStorageGet(localStorage, 'gt_token')) {
    safeStorageRemove(localStorage, 'gt_token');
    safeStorageRemove(localStorage, 'gt_user');
  }
  return token;
};

const IDEMPOTENT_POST_PATHS = new Set([
  '/orders',
  '/payments',
  '/payments/settlement',
  '/payments/create-order',
  '/payments/verify'
]);
const recentIdempotencyKeys = new Map();
const IDEMPOTENCY_KEY_WINDOW_MS = 15000;

export const createIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `gt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
};

export const withIdempotencyKey = (key = createIdempotencyKey()) => ({
  headers: { 'Idempotency-Key': key }
});

function getOrCreateAutoIdempotencyKey(url, data) {
  const normalizedPath = String(url || '').split('?')[0];
  if (!IDEMPOTENT_POST_PATHS.has(normalizedPath)) return null;

  let fingerprintPayload = '';
  try {
    fingerprintPayload = typeof data === 'string' ? data : JSON.stringify(data || {});
  } catch {
    fingerprintPayload = '';
  }
  const cacheKey = `${normalizedPath}:${fingerprintPayload}`;
  const now = Date.now();
  const existing = recentIdempotencyKeys.get(cacheKey);
  if (existing && (now - existing.createdAt) < IDEMPOTENCY_KEY_WINDOW_MS) {
    return existing.key;
  }
  const key = createIdempotencyKey();
  recentIdempotencyKeys.set(cacheKey, { key, createdAt: now });
  if (recentIdempotencyKeys.size > 50) {
    for (const [k, entry] of recentIdempotencyKeys.entries()) {
      if (now - entry.createdAt >= IDEMPOTENCY_KEY_WINDOW_MS) {
        recentIdempotencyKeys.delete(k);
      }
    }
  }
  return key;
}

API.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;

  if (String(config.method || 'get').toLowerCase() === 'post') {
    config.headers = config.headers || {};
    if (!config.headers['Idempotency-Key'] && !config.headers['X-Idempotency-Key']) {
      const autoKey = getOrCreateAutoIdempotencyKey(config.url, config.data);
      if (autoKey) {
        config.headers['Idempotency-Key'] = autoKey;
      }
    }
  }

  return config;
});

let refreshPromise = null;

const clearClientAuth = () => {
  safeStorageRemove(sessionStorage, 'gt_token');
  safeStorageRemove(sessionStorage, 'gt_user');
  safeStorageRemove(localStorage, 'gt_token');
  safeStorageRemove(localStorage, 'gt_user');
  safeStorageRemove(localStorage, SESSION_HINT_KEY);
};

const isAuthEndpoint = (url = '') => /\/auth\/(login|register|google(?:\/link)?|refresh|logout|send-otp|verify-otp|forgot-password|reset-password)/.test(url);

const refreshAccessToken = async () => {
  if (!refreshPromise) {
    refreshPromise = API.post('/auth/refresh')
      .then(({ data }) => {
        if (!data?.token) throw new Error('Refresh response did not contain an access token');
        safeStorageSet(sessionStorage, 'gt_token', data.token);
        if (data.user) safeStorageSet(sessionStorage, 'gt_user', JSON.stringify(data.user));
        safeStorageSet(localStorage, SESSION_HINT_KEY, '1');
        return data.token;
      })
      .catch((err) => {
        safeStorageRemove(localStorage, SESSION_HINT_KEY);
        throw err;
      })
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
};

API.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && original && !original._retry && !isAuthEndpoint(original.url)) {
      original._retry = true;
      try {
        const token = await refreshAccessToken();
        original.headers = original.headers || {};
        original.headers.Authorization = `Bearer ${token}`;
        return API(original);
      } catch {
        clearClientAuth();
        if (window.location.pathname !== '/login') window.location.href = '/login';
      }
    }

    if (error.response?.status === 401 && (!original || isAuthEndpoint(original.url))) {
      // Login errors remain on the login page; protected API errors clear the
      // local session after refresh has failed.
      if (original && !isAuthEndpoint(original.url)) clearClientAuth();
    }
    return Promise.reject(error);
  }
);

// Auth
export const login = (data) => API.post('/auth/login', data);
export const register = (data) => API.post('/auth/register', data);
export const googleLogin = (data) => API.post('/auth/google', data);
export const googleLink = (data) => API.post('/auth/google/link', data);
export const getGoogleConfig = () => API.get('/auth/google/config');
export const refreshSession = () => refreshAccessToken();
export const logout = () => API.post('/auth/logout');
export const logoutAll = () => API.post('/auth/logout-all');
export const sendOtp = (data) => API.post('/auth/send-otp', data);
export const verifyOtp = (data) => API.post('/auth/verify-otp', data);
export const getMe = () => API.get('/auth/me');
export const updateProfile = (data) => API.put('/auth/profile', data);
export const changePassword = (data) => API.put('/auth/password', data);
export const deleteAccount = () => API.delete('/auth/account');
export const forgotPassword = (data) => API.post('/auth/forgot-password', data);
export const resetPassword = (data) => API.post('/auth/reset-password', data);
export const validatePassword = (data) => API.post('/auth/validate-password', data);

// Products
export const getProducts = (params) => API.get('/products', { params });
export const getProduct = (id) => API.get(`/products/${id}`);
export const getCategories = () => API.get('/products/categories');
export const createProduct = (data) => API.post('/products', data);
export const updateProduct = (id, data) => API.put(`/products/${id}`, data);
export const updateStock = (id, data) => API.put(`/products/${id}/stock`, data);
export const deleteProduct = (id) => API.delete(`/products/${id}`);
export const getLowStock = (params) => API.get('/products/low-stock', ...(params ? [{ params }] : []));
export const getFeaturedProducts = () => API.get('/products/featured');
export const uploadProductImages = (id, formData, onUploadProgress) => API.post(`/products/${id}/images`, formData, {
  headers: { 'Content-Type': 'multipart/form-data' },
  onUploadProgress
});
export const setPrimaryProductImage = (id, imageUrl) => API.put(`/products/${id}/images/primary`, { imageUrl });
export const deleteProductImageApi = (id, imageUrl) => API.delete(`/products/${id}/images`, { data: { imageUrl } });
export const bulkUploadProductImages = (formData, onUploadProgress) => API.post('/products/bulk-images', formData, {
  headers: { 'Content-Type': 'multipart/form-data' },
  onUploadProgress
});

// Orders
export const createOrder = (data, config) => API.post('/orders', data, config);
export const getOrders = (params) => API.get('/orders', { params });
export const getOrder = (id) => API.get(`/orders/${id}`);
export const updateOrderStatus = (id, data) => API.put(`/orders/${id}/status`, data);
export const cancelOrder = (id, data) => API.put(`/orders/${id}/cancel`, data);
export const rescheduleOrder = (id, data) => API.put(`/orders/${id}/reschedule`, data);
export const submitUpiReference = (id, data) => API.post(`/orders/${id}/upi-reference`, data);
export const downloadInvoice = (id) => API.get(`/orders/${id}/invoice`, { responseType: 'blob' });
export const getTimeSlots = () => API.get('/orders/time-slots');
export const getUpcomingScheduled = () => API.get('/orders/scheduled/upcoming');

// Payments & Khata
export const createPayment = (data, config) => API.post('/payments', data, config);
export const getPayments = (params) => API.get('/payments', { params });
export const getPendingPayments = (params) => API.get('/payments/pending', ...(params ? [{ params }] : []));
export const createSettlement = (data, config) => API.post('/payments/settlement', data, config);
export const createPaymentOrder = (data, config) => API.post('/payments/create-order', data, config);
export const verifyPayment = (data, config) => API.post('/payments/verify', data, config);

// Reviews
export const createReview = (data) => API.post('/reviews', data);
export const getProductReviews = (productId, params) => API.get(`/reviews/product/${productId}`, { params });
export const getAllReviews = (params) => API.get('/reviews', { params });
export const deleteReview = (id) => API.delete(`/reviews/${id}`);
export const updateReview = (id, data) => API.put(`/reviews/${id}`, data);
export const moderateReview = (id, data) => API.put(`/reviews/${id}/moderate`, data);
export const markReviewHelpful = (id) => API.put(`/reviews/${id}/helpful`);

// Notifications
export const getNotifications = (params) => API.get('/notifications', { params });
export const markRead = (id) => API.put(`/notifications/${id}/read`);
export const markAllRead = () => API.put('/notifications/read-all');
export const createNotification = (data) => API.post('/notifications', data);
export const deleteNotification = (id) => API.delete(`/notifications/${id}`);
export const clearReadNotifications = () => API.delete('/notifications/clear-read');

// Dashboard
export const getDashboardStats = () => API.get('/dashboard/stats');
export const getChartData = () => API.get('/dashboard/chart-data');
export const getAutoReorder = (params) => API.get('/dashboard/auto-reorder', ...(params ? [{ params }] : []));

// Backups
export const getBackups = (params) => API.get('/backups', ...(params ? [{ params }] : []));
export const triggerBackup = () => API.post('/backups/trigger', undefined, { timeout: 60000 });
export const verifyBackup = (filename) => API.post(`/backups/verify/${filename}`, undefined, { timeout: 60000 });
export const restoreBackup = (filename) => API.post(`/backups/restore/${filename}`, undefined, { timeout: 60000 });
export const downloadBackup = (filename) => API.get(`/backups/download/${filename}`, { responseType: 'blob', timeout: 60000 });

// Settings
export const getSettings = () => API.get('/settings');
export const updateSettings = (data) => API.put('/settings', data);
export const checkServiceability = (lat, lng) => API.post('/settings/check-serviceability', { lat, lng });
export const getCoverageStats = () => API.get('/settings/coverage-stats');

// Reports
export const getSalesReport = (params) => API.get('/reports/sales', { params });
export const getProfitLoss = (params) => API.get('/reports/profit-loss', { params });
export const exportOrders = () => API.get('/reports/export/orders', { responseType: 'blob' });
export const exportProducts = () => API.get('/reports/export/products', { responseType: 'blob' });

// Users (admin)
export const getUsers = (params) => API.get('/users', { params });
export const getUser = (id) => API.get(`/users/${id}`);
export const updateUser = (id, data) => API.put(`/users/${id}`, data);
export const deleteUser = (id) => API.delete(`/users/${id}`);
export const getUserStats = () => API.get('/users/stats/summary');
export const getCreditHistory = (id, params) => API.get(`/users/${id}/credit-history`, { params });

// Audit
export const getAuditLogs = (params) => API.get('/audit', { params });

// Suppliers
export const createSupplier = (data) => API.post('/suppliers', data);
export const getSuppliers = (params) => API.get('/suppliers', ...(params ? [{ params }] : []));
export const createPurchaseOrder = (data) => API.post('/suppliers/po', data);
export const getPurchaseOrders = (params) => API.get('/suppliers/po', ...(params ? [{ params }] : []));
export const receivePurchaseOrder = (id) => API.put(`/suppliers/po/${id}/receive`);
export const createSupplierPayment = (data) => API.post('/suppliers/payment', data);

// Expenses
export const createExpense = (data) => API.post('/expenses', data);
export const getExpenses = (params) => API.get('/expenses', { params });
export const updateExpense = (id, data) => API.put(`/expenses/${id}`, data);
export const deleteExpense = (id) => API.delete(`/expenses/${id}`);

// Deliveries
export const assignDelivery = (data) => API.post('/deliveries', data);
export const getDeliveries = (params) => API.get('/deliveries', { params });
export const updateDeliveryStatus = (id, data) => API.put(`/deliveries/${id}/status`, data);
export const getTodayPriority = () => API.get('/deliveries/today-priority');

// Bulk Data Import
export const getImportTemplate = (type, format = 'xlsx') =>
  API.get(`/import/template/${type}`, { params: { format }, responseType: 'blob' });
export const previewProductImport = (formData) =>
  API.post('/import/products/preview', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
export const commitProductImport = (data) => API.post('/import/products/commit', data);
export const previewCustomerImport = (formData) =>
  API.post('/import/customers/preview', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
export const commitCustomerImport = (data) => API.post('/import/customers/commit', data);
export const previewInventoryImport = (formData) =>
  API.post('/import/inventory/preview', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
export const commitInventoryImport = (data) => API.post('/import/inventory/commit', data);

// Ganesh AI Business Assistant
export const getAiSnapshot = () => API.get('/ai/snapshot');
export const askAiAssistant = (query) => API.post('/ai/assistant', { query });

// ── Phase 1: Staff Management (admin/manager) ──
export const getStaff = (params) => API.get('/staff', { params });
export const getStaffById = (id) => API.get(`/staff/${id}`);
export const createStaff = (data) => API.post('/staff', data);
export const updateStaff = (id, data) => API.put(`/staff/${id}`, data);

export const getPartners = (params) => API.get('/staff/partners', { params });
export const createPartner = (data) => API.post('/staff/partners', data);
export const updatePartner = (id, data) => API.put(`/staff/partners/${id}`, data);

// ── Phase 1: Worker Portal (staff role) ──
export const getWorkerMe = () => API.get('/worker/me');
export const getWorkerDeliveries = (params) => API.get('/worker/deliveries', { params });
export const getWorkerDelivery = (id) => API.get(`/worker/deliveries/${id}`);
export const updateWorkerDeliveryStatus = (id, data) => API.put(`/worker/deliveries/${id}/status`, data);
export const workerCollectPayment = (id, data) => API.post(`/worker/deliveries/${id}/payment`, data);

// ── Phase 2: Customer Khata Lock/Unlock Control ──
export const getKhataCustomers = (params) => API.get('/khata/customers', { params });
export const getKhataTransactions = (params) => API.get('/khata/transactions', { params });
export const getKhataHistory = (id, params) => API.get(`/khata/${id}/history`, { params });
export const lockCustomerKhata = (id, data) => API.post(`/khata/${id}/lock`, data);
export const unlockCustomerKhata = (id, data) => API.post(`/khata/${id}/unlock`, data);

// ── Phase 2: Customer Product Requests ──
export const createProductRequest = (data) => API.post('/product-requests', data);
export const getMyProductRequests = (params) => API.get('/product-requests/my', { params });
export const getProductRequests = (params) => API.get('/product-requests', { params });
export const approveProductRequest = (id, data) => API.post(`/product-requests/${id}/approve`, data);
export const rejectProductRequest = (id, data) => API.post(`/product-requests/${id}/reject`, data);
export const fulfillProductRequest = (id) => API.put(`/product-requests/${id}/fulfill`);

// ── Phase 2: AI Supplier Bill Scanner ──
export const scanSupplierBill = (formData) =>
  API.post('/supplier-bills/scan', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 45000
  });
export const getSupplierBills = (params) => API.get('/supplier-bills', { params });
export const getSupplierBill = (id) => API.get(`/supplier-bills/${id}`);
export const approveSupplierBill = (id, data) => API.post(`/supplier-bills/${id}/approve`, data);
export const rejectSupplierBill = (id, data) => API.post(`/supplier-bills/${id}/reject`, data);

// ── GRAHAK AI: 100 AI Customer Read-Only Simulator (admin only) ──
export const getGrahakStatus = () => API.get('/grahak/status');
export const getGrahakSettings = () => API.get('/grahak/settings');
export const getGrahakRuns = (params) => API.get('/grahak/runs', { params });
export const getGrahakRun = (id, params) => API.get(`/grahak/runs/${id}`, { params });
export const getGrahakPersonas = (params) => API.get('/grahak/personas', { params });
export const getGrahakResults = (params) => API.get('/grahak/results', { params });
export const startGrahakRun = (data) => API.post('/grahak/runs', data);
export const pauseGrahakRun = (id) => API.post(`/grahak/runs/${id}/pause`);
export const resumeGrahakRun = (id) => API.post(`/grahak/runs/${id}/resume`);
export const cancelGrahakRun = (id) => API.post(`/grahak/runs/${id}/cancel`);
export const exportGrahakReport = (id, format = 'json') =>
  API.get(`/grahak/runs/${id}/report`, {
    params: { format, download: 'true' },
    responseType: format === 'html' ? 'text' : 'json'
  });

// Background Jobs & Observability Metrics (admin/manager)
export const getJobs = (params) => API.get('/jobs', { params });
export const getJob = (id) => API.get(`/jobs/${id}`);
export const enqueueJob = (data) => API.post('/jobs', data);
export const retryJob = (id, params) => API.post(`/jobs/${id}/retry`, null, { params });
export const getLatencyMetrics = () => API.get('/metrics/latency');

// Public Contact / Enquiry
export const submitContactEnquiry = (data) => API.post('/contact', data);

export default API;
