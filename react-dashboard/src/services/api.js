const BASE_URL = '/api/v1';

function getAuthHeaders() {
  try {
    const saved = localStorage.getItem('medintel_user');
    if (!saved) return {};
    const parsed = JSON.parse(saved);
    if (parsed && parsed.access_token) {
      return { Authorization: `Bearer ${parsed.access_token}` };
    }
  } catch {
    // ignore storage read error
  }
  return {};
}

function getTzOffset() {
  return new Date().getTimezoneOffset();
}

async function parseErrorResponse(response, fallback = null) {
  let errDetail = fallback || `${response.status} ${response.statusText}`;
  try {
    const errJson = await response.json();
    if (errJson.detail) errDetail = errJson.detail;
    if (errJson.error && errJson.error.message) errDetail = errJson.error.message;
  } catch {
    // ignore non-json body
  }
  const err = new Error(errDetail);
  err.status = response.status;
  err.isHttpError = true;
  return err;
}

async function fetchAPI(endpoint, options = {}) {
  try {
    const isFullUrl = endpoint.startsWith('http') || endpoint.startsWith('/api/');
    const url = isFullUrl ? endpoint : `${BASE_URL}${endpoint}`;

    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
        ...options.headers,
      },
    });

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    return await response.json();
  } catch (error) {
    console.error(`Fetch API Error (${endpoint}):`, error);
    throw error;
  }
}

function buildQueryString(params = {}) {
  const cleanParams = new URLSearchParams();
  Object.keys(params).forEach(key => {
    const val = params[key];
    if (val !== undefined && val !== null && val !== '') {
      cleanParams.append(key, val);
    }
  });
  const str = cleanParams.toString();
  return str ? `?${str}` : '';
}

export const api = {
  // ── Authentication ─────────────────────────────────────────────────
  auth: {
    login: async (username, password) => {
      const formData = new URLSearchParams();
      formData.append('username', username);
      formData.append('password', password);
      const response = await fetch(`${BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData,
      });
      if (!response.ok) {
        throw await parseErrorResponse(response, 'Login failed');
      }
      return await response.json();
    },
    register: async (email, password, role = 'worker') =>
      fetchAPI('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, role }) }),
    getMe: async () => fetchAPI('/auth/me'),
    getUsers: async (skip = 0, limit = 100) => fetchAPI(`/auth/users?skip=${skip}&limit=${limit}`),
    updateUserRole: async (userId, role) =>
      fetchAPI(`/auth/users/${userId}/role`, { method: 'POST', body: JSON.stringify({ role }) }),
  },

  // ── Patient Management ─────────────────────────────────────────────
  patients: {
    list: async (params = {}) => {
      const queryStr = buildQueryString(params);
      return fetchAPI(`/patients${queryStr}`);
    },
    get: async (id) => fetchAPI(`/patients/${id}`),
    create: async (data) => fetchAPI('/patients', { method: 'POST', body: JSON.stringify(data) }),
    update: async (id, data) => fetchAPI(`/patients/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    archive: async (id) => fetchAPI(`/patients/${id}`, { method: 'DELETE' }),
    getTimeline: async (id) => fetchAPI(`/patients/${id}/timeline`),
    addConsultation: async (id, data) => fetchAPI(`/patients/${id}/consultations`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // ── AI Medical Assistant ───────────────────────────────────────────
  assistant: {
    chat: async (message, language = 'en', userId = null, patientId = null, location = null) =>
      fetchAPI('/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({ message, language, user_id: userId, patient_id: patientId, location }),
      }),
    getHistory: async (userId) => fetchAPI(`/assistant/history/${userId}`),
    clearHistory: async (userId) => fetchAPI(`/assistant/history/${userId}`, { method: 'DELETE' }),
  },

  // ── Healthcare RAG ─────────────────────────────────────────────────
  rag: {
    query: async (query, patientId = null, documentId = null) =>
      fetchAPI('/rag/query', {
        method: 'POST',
        body: JSON.stringify({ query, patient_id: patientId, document_id: documentId }),
      }),
    uploadDocument: async (file, patientId = null, docType = 'medical_report') => {
      const formData = new FormData();
      formData.append('file', file);
      if (patientId) formData.append('patient_id', patientId);
      formData.append('doc_type', docType);
      const response = await fetch(`${BASE_URL}/rag/upload`, { method: 'POST', body: formData });
      if (!response.ok) {
        let errDetail = `${response.status} ${response.statusText}`;
        try {
          const errJson = await response.json();
          if (errJson.detail) errDetail = errJson.detail;
          if (errJson.error && errJson.error.message) errDetail = errJson.error.message;
        } catch (_) {}
        throw new Error(errDetail);
      }
      return await response.json();
    },
    getPatientDocuments: async (patientId) => fetchAPI(`/rag/patient/${patientId}`),
  },

  // ── Nearby Hospitals ───────────────────────────────────────────────
  hospitals: {
    getNearby: async (lat, lon, radius = 5.0) =>
      fetchAPI(`/hospitals/nearby?latitude=${lat}&longitude=${lon}&radius=${radius}`),
  },

  // ── Medicines & Prescriptions ──────────────────────────────────────
  medicines: {
    search: async (query) => fetchAPI(`/medicines/search?query=${encodeURIComponent(query)}`),
    checkSafety: async (patientId, medicineNames) =>
      fetchAPI('/medicines/check-safety', {
        method: 'POST',
        body: JSON.stringify({ patient_id: patientId, medicine_names: medicineNames }),
      }),
    createPrescription: async (data) =>
      fetchAPI('/medicines/prescriptions', { method: 'POST', body: JSON.stringify(data) }),
    getPatientPrescriptions: async (patientId) => fetchAPI(`/medicines/prescriptions/patient/${patientId}`),
    ocrPrescription: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      const response = await fetch(`${BASE_URL}/medicines/prescriptions/ocr`, { method: 'POST', body: formData });
      if (!response.ok) throw new Error('Prescription OCR failed');
      return await response.json();
    },
  },

  // ── Offline Sync API ───────────────────────────────────────────────
  sync: {
    batch: async (items, workerId = null) =>
      fetchAPI('/sync/batch', {
        method: 'POST',
        body: JSON.stringify({ worker_id: workerId, items }),
      }),
  },

  // ── Insurance Claim Intelligence ───────────────────────────────────
  insurance: {
    calculateClaim: async (billFile, policyFile, patientId = null) => {
      const formData = new FormData();
      formData.append('bill_file', billFile);
      formData.append('policy_file', policyFile);
      if (patientId) formData.append('patient_id', patientId);
      const response = await fetch(`${BASE_URL}/insurance/calculate`, { method: 'POST', body: formData });
      if (!response.ok) {
        let errDetail = `${response.status} ${response.statusText}`;
        try {
          const errJson = await response.json();
          if (errJson.detail) errDetail = errJson.detail;
          if (errJson.error && errJson.error.message) errDetail = errJson.error.message;
        } catch (_) {}
        throw new Error(errDetail);
      }
      return await response.json();
    },
    getPatientClaims: async (patientId) => fetchAPI(`/insurance/claims/patient/${patientId}`),
  },

  // ── Emergency Triage Queue ─────────────────────────────────────────
  emergency: {
    report: async (data) => fetchAPI('/emergency', { method: 'POST', body: JSON.stringify(data) }),
    getQueue: async (status = null, severity = null) => {
      const params = new URLSearchParams();
      if (status) params.append('status', status);
      if (severity) params.append('severity', severity);
      return fetchAPI(`/emergency?${params.toString()}`);
    },
    updateCase: async (caseId, data) => fetchAPI(`/emergency/${caseId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  },

  // ── Notification Center ────────────────────────────────────────────
  notifications: {
    list: async () => fetchAPI('/notifications'),
    markRead: async (notifId) => fetchAPI(`/notifications/${notifId}/read`, { method: 'POST' }),
    markAllRead: async () => fetchAPI('/notifications/read-all', { method: 'POST' }),
  },

  // ── Dashboard Reports & Analytics ──────────────────────────────────
  analytics: {
    getSummary: async () => fetchAPI('/analytics/summary'),
  },

  // ── Audit Logs ─────────────────────────────────────────────────────
  audit: {
    listLogs: async (params = {}) => {
      const queryStr = buildQueryString(params);
      return fetchAPI(`/audit${queryStr}`);
    },
  },

  // ── System Health & Readiness ──────────────────────────────────────
  system: {
    getHealth: async () => fetchAPI('/api/health'),
    getReady: async () => fetchAPI('/api/ready'),
  },

  // ── Digital Prescription Management ────────────────────────────────
  prescriptions: {
    upload: async (formData) => {
      const response = await fetch(`${BASE_URL}/prescriptions/upload`, {
        method: 'POST',
        headers: { ...getAuthHeaders() },
        body: formData,
      });
      if (!response.ok) {
        throw await parseErrorResponse(response, 'Prescription upload failed');
      }
      return await response.json();
    },
    list: async (params = {}) => {
      const queryStr = buildQueryString(params);
      return fetchAPI(`/prescriptions${queryStr}`);
    },
    get: async (id) => fetchAPI(`/prescriptions/${id}`),
    delete: async (id) => fetchAPI(`/prescriptions/${id}`, { method: 'DELETE' }),
    fetchFileBlob: async (id, mode = 'view') => {
      const endpoint = mode === 'download' ? 'download' : 'view';
      const response = await fetch(`${BASE_URL}/prescriptions/${id}/${endpoint}`, {
        method: 'GET',
        headers: { ...getAuthHeaders() },
      });
      if (!response.ok) {
        throw await parseErrorResponse(response, 'Unable to load prescription file');
      }
      const blob = await response.blob();
      return {
        blob,
        mimeType: response.headers.get('content-type') || blob.type || 'application/octet-stream',
      };
    },
  },

  // ── Medicine Reminder System ───────────────────────────────────────
  reminders: {
    getDashboard: async (patientId = null) => {
      const qs = buildQueryString({ patient_id: patientId, tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/dashboard${qs}`);
    },
    addMedicine: async (data) =>
      fetchAPI('/reminders/medicines', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    listMedicines: async (params = {}) => {
      const qs = buildQueryString({ ...params, tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/medicines${qs}`);
    },
    updateMedicine: async (id, data) => {
      const qs = buildQueryString({ tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/medicines/${id}${qs}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    deleteMedicine: async (id) =>
      fetchAPI(`/reminders/medicines/${id}`, { method: 'DELETE' }),
    refillMedicine: async (id, data) =>
      fetchAPI(`/reminders/medicines/${id}/refill`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    getUpcoming: async (params = {}) => {
      const qs = buildQueryString({ ...params, tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/upcoming${qs}`);
    },
    markStatus: async (entryId, status, notes = null) => {
      const qs = buildQueryString({ tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/history/${entryId}/status${qs}`, {
        method: 'POST',
        body: JSON.stringify({ status, notes }),
      });
    },
    getHistory: async (params = {}) => {
      const qs = buildQueryString({ ...params, tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/history${qs}`);
    },
    getRefills: async (status = 'open') => {
      const qs = buildQueryString({ status });
      return fetchAPI(`/reminders/refills${qs}`);
    },
    acknowledgeRefill: async (id) =>
      fetchAPI(`/reminders/refills/${id}/acknowledge`, { method: 'POST' }),
    dismissRefill: async (id) =>
      fetchAPI(`/reminders/refills/${id}/dismiss`, { method: 'POST' }),
    checkNotifications: async (windowMinutes = 90) => {
      const qs = buildQueryString({ window_minutes: windowMinutes, tz_offset_minutes: getTzOffset() });
      return fetchAPI(`/reminders/check-notifications${qs}`, { method: 'POST' });
    },
  },
};
