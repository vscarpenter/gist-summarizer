import { jest } from '@jest/globals';

// Set env before importing module
process.env.ALLOWED_ORIGIN = 'https://example.cloudfront.net';

const { respond, isOptionsRequest, getRequestId, logRequest, logError } = await import('../httpHelpers.mjs');

describe('respond', () => {
  it('returns correctly shaped API Gateway response', () => {
    const result = respond(200, { message: 'ok' });

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ message: 'ok' });
    expect(result.headers['Content-Type']).toBe('application/json');
  });

  it('includes CORS headers from ALLOWED_ORIGIN env', () => {
    const result = respond(200, {});

    expect(result.headers['Access-Control-Allow-Origin']).toBe('https://example.cloudfront.net');
    expect(result.headers['Access-Control-Allow-Headers']).toBe('Content-Type');
    expect(result.headers['Access-Control-Allow-Methods']).toBe('GET, POST, OPTIONS');
  });

  it('serializes body as JSON string', () => {
    const result = respond(201, { id: '123', title: 'Test' });

    expect(typeof result.body).toBe('string');
    expect(JSON.parse(result.body)).toEqual({ id: '123', title: 'Test' });
  });
});

describe('isOptionsRequest', () => {
  it('detects HTTP API v2 OPTIONS via requestContext.http.method', () => {
    const event = { requestContext: { http: { method: 'OPTIONS' } } };
    expect(isOptionsRequest(event)).toBe(true);
  });

  it('detects REST API OPTIONS via httpMethod', () => {
    const event = { httpMethod: 'OPTIONS' };
    expect(isOptionsRequest(event)).toBe(true);
  });

  it('returns false for GET requests', () => {
    const event = { httpMethod: 'GET' };
    expect(isOptionsRequest(event)).toBe(false);
  });

  it('returns false for POST requests', () => {
    const event = { requestContext: { http: { method: 'POST' } } };
    expect(isOptionsRequest(event)).toBe(false);
  });

  it('handles empty event gracefully', () => {
    expect(isOptionsRequest({})).toBe(false);
  });
});

describe('getRequestId', () => {
  it('extracts requestId from event context', () => {
    const event = { requestContext: { requestId: 'abc-123' } };
    expect(getRequestId(event)).toBe('abc-123');
  });

  it('returns "unknown" when no requestId present', () => {
    expect(getRequestId({})).toBe('unknown');
  });
});

describe('logRequest', () => {
  let consoleSpy;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('logs structured JSON with request metadata', () => {
    const event = {
      requestContext: {
        requestId: 'req-456',
        http: { method: 'POST', path: '/api/articles', sourceIp: '1.2.3.4' },
      },
    };

    const requestId = logRequest(event);

    expect(requestId).toBe('req-456');
    expect(consoleSpy).toHaveBeenCalledTimes(1);

    const logged = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(logged.level).toBe('INFO');
    expect(logged.message).toBe('request_received');
    expect(logged.requestId).toBe('req-456');
    expect(logged.method).toBe('POST');
    expect(logged.path).toBe('/api/articles');
    expect(logged.sourceIp).toBe('1.2.3.4');
  });

  it('falls back to REST API event shape', () => {
    const event = {
      httpMethod: 'GET',
      path: '/api/search',
      requestContext: { identity: { sourceIp: '5.6.7.8' } },
    };

    logRequest(event);

    const logged = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(logged.method).toBe('GET');
    expect(logged.path).toBe('/api/search');
    expect(logged.sourceIp).toBe('5.6.7.8');
  });
});

describe('logError', () => {
  let consoleSpy;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('logs structured error JSON with details', () => {
    logError('req-789', 'fetch_failed', { url: 'https://example.com', error: 'timeout' });

    expect(consoleSpy).toHaveBeenCalledTimes(1);

    const logged = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(logged.level).toBe('ERROR');
    expect(logged.message).toBe('fetch_failed');
    expect(logged.requestId).toBe('req-789');
    expect(logged.url).toBe('https://example.com');
    expect(logged.error).toBe('timeout');
  });
});
