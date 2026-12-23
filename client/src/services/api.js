const API_BASE = '/api';

/**
 * HTTP API client for communicating with the Node.js/Express backend.
 * Uses native fetch and handles structured error envelopes.
 * Transmits authentication credentials (HttpOnly cookies) with same-origin requests.
 */
async function request(endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };

  let response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers
    });
  } catch (networkError) {
    if (networkError && (networkError.name === 'AbortError' || networkError.code === 'ABORT_ERR')) {
      throw networkError;
    }
    const error = new Error(`Network failure connecting to backend: ${networkError.message}`);
    error.code = 'NETWORK_ERROR';
    error.status = 0;
    throw error;
  }

  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  let data;

  if (isJson) {
    try {
      data = await response.json();
    } catch (parseError) {
      const error = new Error(`Malformed JSON response from backend: ${parseError.message}`);
      error.status = response.status;
      error.code = 'MALFORMED_RESPONSE';
      throw error;
    }
  } else {
    data = await response.text();
  }

  if (!response.ok) {
    const errorMessage = data?.error?.message
      || (typeof data === 'string' && data.trim() ? data.trim() : response.statusText)
      || 'Unknown server error';
    const error = new Error(errorMessage);
    error.status = response.status;
    error.code = data?.error?.code || 'API_ERROR';
    error.data = data;
    throw error;
  }

  return data;
}

export const api = {
  /**
   * Health status check
   */
  getHealth: () => request('/health'),

  /**
   * Retrieve currently authenticated user session via HttpOnly cookie.
   */
  getCurrentUser: () => request('/auth/me'),

  /**
   * Authenticate with email and password; establishes HttpOnly session cookie.
   */
  login: ({ email, password } = {}) => {
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      const err = new Error('Email and password are required.');
      err.code = 'MISSING_CREDENTIALS';
      err.status = 400;
      return Promise.reject(err);
    }
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: email.trim(),
        password
      })
    });
  },

  /**
   * Register a new analyst account; establishes HttpOnly session cookie.
   */
  register: ({ email, password, displayName } = {}) => {
    if (typeof email !== 'string' || !email.trim()) {
      const err = new Error('A valid email address is required.');
      err.code = 'INVALID_EMAIL';
      err.status = 400;
      return Promise.reject(err);
    }
    if (typeof password !== 'string' || password.length < 8) {
      const err = new Error('Password must be at least 8 characters long.');
      err.code = 'WEAK_PASSWORD';
      err.status = 400;
      return Promise.reject(err);
    }
    const payload = {
      email: email.trim(),
      password
    };
    if (typeof displayName === 'string' && displayName.trim()) {
      payload.displayName = displayName.trim();
    }
    return request('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  /**
   * Sign out and revoke active JWT cookie session.
   */
  logout: () => request('/auth/logout', { method: 'POST' }),

  /**
   * List sessions belonging to the authenticated user (supports optional { page, limit } pagination).
   */
  listSessions: (params = {}) => {
    const query = new URLSearchParams();
    if (params && typeof params === 'object') {
      if (params.page !== undefined && params.page !== null) {
        query.set('page', String(params.page));
      }
      if (params.limit !== undefined && params.limit !== null) {
        query.set('limit', String(params.limit));
      }
    }
    const qs = query.toString();
    return request(qs ? `/sessions?${qs}` : '/sessions');
  },

  /**
   * Create a new analysis session using the backend contract.
   * Accepts optional { agentName, provider, model }.
   */
  createSession: (data = {}) => {
    const payload = typeof data === 'object' && data !== null ? data : {};
    return request('/sessions', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  /**
   * Retrieve a session and its chronological message history by ID.
   * Strictly verified by the backend against authenticated user ownership.
   */
  getSession: (id) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to retrieve a session.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}`);
  },

  /**
   * Clear message history for a specific session.
   */
  clearSessionMessages: (id) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to clear messages.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}/messages`, {
      method: 'DELETE'
    });
  },

  /**
   * Delete a session and its associated messages by ID.
   */
  deleteSession: (id) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to delete a session.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}`, {
      method: 'DELETE'
    });
  },

  /**
   * Upload and profile a dataset file for a specific session.
   */
  uploadSessionDataset: (id, file) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to upload a dataset.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    if (!file || typeof file.name !== 'string' || !file.name.trim()) {
      const err = new Error('A valid dataset file is required.');
      err.code = 'INVALID_FILENAME';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}/dataset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name.trim())
      },
      body: file
    });
  },

  /**
   * Remove the attached dataset from a specific session.
   */
  deleteSessionDataset: (id) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to remove a dataset.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}/dataset`, {
      method: 'DELETE'
    });
  },

  /**
   * Execute Python code inside the isolated session sandbox.
   */
  executeSessionCode: (id, code) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to execute code.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    if (typeof code !== 'string' || !code.trim()) {
      const err = new Error('Python code cannot be empty.');
      err.code = 'INVALID_CODE';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}/execute`, {
      method: 'POST',
      body: JSON.stringify({ code })
    });
  },

  /**
   * Update session configuration (provider, model, agentName).
   */
  updateSession: (id, data = {}) => {
    if (!id || typeof id !== 'string' || !id.trim()) {
      const err = new Error('A valid session ID string is required to update a session.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/sessions/${encodeURIComponent(id.trim())}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  },

  /**
   * List all configured BYOK credentials for the authenticated user.
   */
  getKeys: () => request('/keys'),

  /**
   * Sets or replaces the API credential for a specific provider.
   * Enforces mandatory upstream validation; supports AbortSignal.
   */
  setKey: (provider, apiKey, options = {}) => {
    if (!provider || typeof provider !== 'string' || !provider.trim()) {
      const err = new Error('A valid provider string is required.');
      err.code = 'INVALID_PROVIDER';
      err.status = 400;
      return Promise.reject(err);
    }
    if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
      const err = new Error('API key cannot be empty.');
      err.code = 'INVALID_API_KEY';
      err.status = 400;
      return Promise.reject(err);
    }
    const { signal, ...fetchOpts } = options;
    return request(`/keys/${encodeURIComponent(provider.trim().toLowerCase())}`, {
      method: 'POST',
      body: JSON.stringify({ apiKey: apiKey.trim() }),
      signal,
      ...fetchOpts
    });
  },

  /**
   * Triggers on-demand re-validation of an existing stored credential.
   */
  validateKey: (provider) => {
    if (!provider || typeof provider !== 'string' || !provider.trim()) {
      const err = new Error('A valid provider string is required.');
      err.code = 'INVALID_PROVIDER';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/keys/${encodeURIComponent(provider.trim().toLowerCase())}/validate`, {
      method: 'POST'
    });
  },

  /**
   * Deletes a stored provider credential.
   */
  deleteKey: (provider) => {
    if (!provider || typeof provider !== 'string' || !provider.trim()) {
      const err = new Error('A valid provider string is required.');
      err.code = 'INVALID_PROVIDER';
      err.status = 400;
      return Promise.reject(err);
    }
    return request(`/keys/${encodeURIComponent(provider.trim().toLowerCase())}`, {
      method: 'DELETE'
    });
  },

  /**
   * Send a user message and receive the assistant completion.
   * Strictly transmits { sessionId, content } without client-side provider/model overrides.
   * Inference provider and model are resolved authoritatively by the backend from the persisted session record.
   */
  sendChatMessage: (sessionId, content) => {
    if (!sessionId || typeof sessionId !== 'string' || !sessionId.trim()) {
      const err = new Error('A valid sessionId string is required to send a chat message.');
      err.code = 'INVALID_SESSION_ID';
      err.status = 400;
      return Promise.reject(err);
    }
    if (!content || typeof content !== 'string' || !content.trim()) {
      const err = new Error('Message content cannot be empty.');
      err.code = 'INVALID_MESSAGE_CONTENT';
      err.status = 400;
      return Promise.reject(err);
    }

    return request('/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        sessionId: sessionId.trim(),
        content: content.trim()
      })
    });
  }
};

export default api;
