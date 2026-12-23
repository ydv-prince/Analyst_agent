/**
 * Global Express error handling middleware.
 * Ensures consistent JSON responses and prevents credential or stack trace leakage.
 */
export function errorHandler(err, req, res, next) {
  let status = err.status || err.statusCode || 500;
  let code = err.code || (status === 404 ? 'NOT_FOUND' : status === 400 ? 'BAD_REQUEST' : 'INTERNAL_SERVER_ERROR');

  if (err.code === 'CRYPTO_INPUT_INVALID') {
    status = 400;
    code = 'CRYPTO_INPUT_INVALID';
  } else if (err.code === 'DEK_UNWRAP_FAILED' || err.code === 'PAYLOAD_DECRYPT_FAILED') {
    status = 500;
  }

  // Sanitize message: never expose raw bearer tokens, api keys, or sensitive fragments
  let message = err.message || 'An unexpected error occurred';
  if (typeof message === 'string') {
    message = message.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
    message = message.replace(/x-goog-api-key:\s*[^\s,]+/gi, 'x-goog-api-key: [REDACTED]');
    message = message.replace(/x-api-key:\s*[^\s,]+/gi, 'x-api-key: [REDACTED]');
    message = message.replace(/key=[a-zA-Z0-9_\-\.]+/gi, 'key=[REDACTED]');
    message = message.replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]');
    message = message.replace(/AIzaSy[A-Za-z0-9_-]{33}/g, '[REDACTED_API_KEY]');
    message = message.replace(/mstrl_[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]');
  }

  // In production, never disclose raw internal exception messages for 5xx errors
  if (status >= 500 && process.env.NODE_ENV === 'production') {
    message = 'An unexpected internal server error occurred.';
  }

  res.status(status).json({
    error: {
      code,
      message
    }
  });
}

export default errorHandler;
