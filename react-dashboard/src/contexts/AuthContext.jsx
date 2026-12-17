import React, { createContext, useContext, useState } from 'react';
import { api } from '../services/api';

const AuthContext = createContext();

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }) {
  // Load saved user from localStorage; require valid access_token for authenticated endpoints
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem('medintel_user');
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (!parsed || !parsed.access_token) {
        localStorage.removeItem('medintel_user');
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });

  const login = async (email, password) => {
    let role = 'worker';
    let userId = 'system-admin';
    let accessToken = null;
    try {
      const data = await api.auth.login(email, password);
      role = data.role || 'worker';
      userId = data.user_id || 'system-admin';
      accessToken = data.access_token || null;
    } catch (err) {
      if (err && err.isHttpError) {
        throw err;
      }
      // If backend is genuinely unreachable, fall back to offline demo mode
      role = email.toLowerCase().includes('admin') ? 'admin' : 'worker';
    }
    const user = { email, role, id: userId, access_token: accessToken };
    localStorage.setItem('medintel_user', JSON.stringify(user));
    setCurrentUser(user);
    return user;
  };

  const logout = () => {
    localStorage.removeItem('medintel_user');
    setCurrentUser(null);
  };

  return (
    <AuthContext.Provider value={{ currentUser, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
