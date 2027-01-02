import { createContext, useContext, useState, useEffect } from 'react';
import { getMe, refreshSession, logout as apiLogout } from '../services/api';

const AuthContext = createContext({ user: null, loading: false });

export const useAuth = () => useContext(AuthContext);

const SESSION_HINT_KEY = 'gt_has_session';

const safeGet = (storage, key) => {
  try { return storage.getItem(key); } catch { return null; }
};

const safeSet = (storage, key, value) => {
  try { storage.setItem(key, value); } catch { /* ignore storage restrictions */ }
};

const safeRemove = (storage, key) => {
  try { storage.removeItem(key); } catch { /* ignore storage restrictions */ }
};

const clearLegacyAuthStorage = () => {
  safeRemove(localStorage, 'gt_token');
  safeRemove(localStorage, 'gt_user');
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    clearLegacyAuthStorage();
    const token = safeGet(sessionStorage, 'gt_token');
    const savedUser = safeGet(sessionStorage, 'gt_user');
    const hasSession = safeGet(localStorage, SESSION_HINT_KEY) === '1';

    if (!(token && savedUser) && !hasSession) {
      setUser(null);
      setLoading(false);
      return;
    }

    const restore = token && savedUser
      ? Promise.resolve(token)
      : refreshSession();

    restore
      .then(() => getMe())
      .then(res => {
        setUser(res.data.user);
        safeSet(sessionStorage, 'gt_user', JSON.stringify(res.data.user));
        safeSet(localStorage, SESSION_HINT_KEY, '1');
      })
      .catch(() => {
        clearLegacyAuthStorage();
        safeRemove(sessionStorage, 'gt_token');
        safeRemove(sessionStorage, 'gt_user');
        safeRemove(localStorage, SESSION_HINT_KEY);
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const loginUser = (userData, token) => {
    clearLegacyAuthStorage();
    safeSet(sessionStorage, 'gt_token', token);
    safeSet(sessionStorage, 'gt_user', JSON.stringify(userData));
    safeSet(localStorage, SESSION_HINT_KEY, '1');
    setUser(userData);
  };

  const logout = async () => {
    try { await apiLogout(); } catch { /* local logout must still complete */ }
    safeRemove(sessionStorage, 'gt_token');
    safeRemove(sessionStorage, 'gt_user');
    safeRemove(localStorage, SESSION_HINT_KEY);
    clearLegacyAuthStorage();
    setUser(null);
  };

  const updateUser = (userData) => {
    safeSet(sessionStorage, 'gt_user', JSON.stringify(userData));
    setUser(userData);
  };

  return (
    <AuthContext.Provider value={{ user, loading, loginUser, logout, updateUser, isAdmin: user?.role === 'admin', isManager: user?.role === 'manager', isCustomer: user?.role === 'customer' }}>
      {children}
    </AuthContext.Provider>
  );
};
