import { jest } from '@jest/globals';

process.env.ALLOWED_ORIGIN = 'https://example.cloudfront.net';
process.env.TABLE_NAME = 'TestArticles';
process.env.BEDROCK_MODEL_ID = 'us.anthropic.claude-3-5-sonnet-20241022-v2:0';

const mockDynamoSend = jest.fn();
const mockBedrockSend = jest.fn();

jest.unstable_mockModule('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.unstable_mockModule('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockDynamoSend })) },
  PutCommand: jest.fn((params) => params),
}));

jest.unstable_mockModule('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: jest.fn(() => ({ send: mockBedrockSend })),
  InvokeModelCommand: jest.fn((params) => params),
}));

// Mock global fetch
const mockFetch = jest.fn();
global.fetch = mockFetch;

const { handler } = await import('../postArticle.mjs');

function makeEvent(body, headers = {}) {
  return {
    httpMethod: 'POST',
    path: '/api/articles',
    requestContext: { requestId: 'test-req' },
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

function mockBedrockResponse(summaryText) {
  const responseBody = JSON.stringify({
    content: [{ text: summaryText }],
  });
  return { body: new TextEncoder().encode(responseBody) };
}

function mockFetchResponse(html, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] || null },
    text: () => Promise.resolve(html),
  };
}

beforeEach(() => {
  mockDynamoSend.mockReset();
  mockBedrockSend.mockReset();
  mockFetch.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('postArticle handler', () => {
  describe('OPTIONS preflight', () => {
    it('returns 200 for OPTIONS request', async () => {
      const result = await handler({ httpMethod: 'OPTIONS' });
      expect(result.statusCode).toBe(200);
    });
  });

  describe('Content-Type validation', () => {
    it('rejects requests without application/json Content-Type', async () => {
      const event = makeEvent({ url: 'https://example.com' }, { 'content-type': 'text/plain' });
      const result = await handler(event);
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Content-Type/);
    });

    it('accepts application/json with charset', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('<html><title>Test</title><body>Content</body></html>'));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary text'));
      mockDynamoSend.mockResolvedValue({});

      const event = makeEvent(
        { url: 'https://example.com/article' },
        { 'content-type': 'application/json; charset=utf-8' },
      );
      const result = await handler(event);

      expect(result.statusCode).toBe(201);
    });
  });

  describe('URL validation', () => {
    it('rejects missing URL', async () => {
      const result = await handler(makeEvent({}));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Invalid URL/);
    });

    it('rejects non-HTTP protocols', async () => {
      const result = await handler(makeEvent({ url: 'ftp://example.com/file' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Invalid URL/);
    });

    it('rejects javascript: protocol', async () => {
      const result = await handler(makeEvent({ url: 'javascript:alert(1)' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Invalid URL/);
    });

    it('rejects invalid URL format', async () => {
      const result = await handler(makeEvent({ url: 'not a url' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Invalid URL/);
    });

    it('rejects malformed JSON body', async () => {
      const event = makeEvent('not-json');
      const result = await handler(event);
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/Invalid request body/);
    });

    it('accepts valid HTTPS URL', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('<html><title>Test</title><body>Content</body></html>'));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockResolvedValue({});

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      expect(result.statusCode).toBe(201);
    });

    it('accepts valid HTTP URL', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('<html><title>Test</title><body>Content</body></html>'));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockResolvedValue({});

      const result = await handler(makeEvent({ url: 'http://example.com/article' }));
      expect(result.statusCode).toBe(201);
    });
  });

  describe('SSRF protection', () => {
    const blockedUrls = [
      ['AWS metadata', 'http://169.254.169.254/latest/meta-data/'],
      ['localhost', 'http://localhost:8080/secret'],
      ['loopback', 'http://127.0.0.1/admin'],
      ['private 10.x', 'http://10.0.0.1/internal'],
      ['private 172.16.x', 'http://172.16.0.1/internal'],
      ['private 192.168.x', 'http://192.168.1.1/admin'],
      ['zero network', 'http://0.0.0.0/'],
      ['GCP metadata', 'http://metadata.google.internal/computeMetadata/'],
    ];

    it.each(blockedUrls)('blocks %s (%s)', async (_, url) => {
      const result = await handler(makeEvent({ url }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/private or reserved/);
    });

    it('allows public IP addresses', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('<html><title>Test</title><body>Content</body></html>'));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockResolvedValue({});

      const result = await handler(makeEvent({ url: 'http://8.8.8.8/article' }));
      expect(result.statusCode).toBe(201);
    });
  });

  describe('article fetching', () => {
    it('returns 502 when fetch fails', async () => {
      mockFetch.mockRejectedValue(new Error('Network error'));

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(502);
      expect(body.error).toBe('Could not fetch article');
    });

    it('returns 504 on fetch timeout (AbortError)', async () => {
      const abortError = new Error('Aborted');
      abortError.name = 'AbortError';
      mockFetch.mockRejectedValue(abortError);

      const result = await handler(makeEvent({ url: 'https://example.com/slow' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(504);
      expect(body.error).toMatch(/timed out/);
    });

    it('returns 502 when HTTP response is not ok', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('', 404));

      const result = await handler(makeEvent({ url: 'https://example.com/missing' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(502);
      expect(body.error).toBe('Could not fetch article');
    });

    it('returns 502 when content-length exceeds limit', async () => {
      mockFetch.mockResolvedValue(
        mockFetchResponse('', 200, { 'content-length': '999999999' }),
      );

      const result = await handler(makeEvent({ url: 'https://example.com/huge' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(502);
      expect(body.error).toBe('Could not fetch article');
    });
  });

  describe('successful article processing', () => {
    const sampleHtml = `
      <html>
        <head><title>Test Article Title</title></head>
        <body>
          <article>
            <p>This is the article content about testing.</p>
          </article>
        </body>
      </html>
    `;

    beforeEach(() => {
      mockFetch.mockResolvedValue(mockFetchResponse(sampleHtml));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('This is a test summary.'));
      mockDynamoSend.mockResolvedValue({});
    });

    it('returns 201 with article record', async () => {
      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(201);
      expect(body.id).toBeTruthy();
      expect(body.title).toBe('Test Article Title');
      expect(body.summary).toBe('This is a test summary.');
      expect(body.domain).toBe('example.com');
      expect(body.url).toBe('https://example.com/article');
      expect(body.pk).toBe('ARTICLE');
      expect(body.createdAt).toBeTruthy();
      expect(body.searchText).toBe('test article title this is a test summary.');
    });

    it('strips www from domain', async () => {
      const result = await handler(makeEvent({ url: 'https://www.example.com/article' }));
      const body = JSON.parse(result.body);

      expect(body.domain).toBe('example.com');
    });

    it('stores article in DynamoDB', async () => {
      await handler(makeEvent({ url: 'https://example.com/article' }));

      expect(mockDynamoSend).toHaveBeenCalledTimes(1);
      const putParams = mockDynamoSend.mock.calls[0][0];
      expect(putParams.TableName).toBe('TestArticles');
      expect(putParams.Item.title).toBe('Test Article Title');
    });
  });

  describe('Bedrock failure', () => {
    it('returns 502 when summarization fails', async () => {
      mockFetch.mockResolvedValue(
        mockFetchResponse('<html><title>Test</title><body>Content</body></html>'),
      );
      mockBedrockSend.mockRejectedValue(new Error('Bedrock throttled'));

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(502);
      expect(body.error).toBe('Summarization failed');
    });
  });

  describe('DynamoDB write failure', () => {
    it('returns 500 when storage fails', async () => {
      mockFetch.mockResolvedValue(
        mockFetchResponse('<html><title>Test</title><body>Content</body></html>'),
      );
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockRejectedValue(new Error('Write capacity exceeded'));

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(500);
      expect(body.error).toBe('Failed to store article');
    });
  });

  describe('HTML extraction', () => {
    it('extracts title from HTML', async () => {
      mockFetch.mockResolvedValue(
        mockFetchResponse('<html><title>  Spaced Title  </title><body>Content</body></html>'),
      );
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockResolvedValue({});

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(body.title).toBe('Spaced Title');
    });

    it('uses "Untitled" when no title tag present', async () => {
      mockFetch.mockResolvedValue(mockFetchResponse('<html><body>No title here</body></html>'));
      mockBedrockSend.mockResolvedValue(mockBedrockResponse('Summary'));
      mockDynamoSend.mockResolvedValue({});

      const result = await handler(makeEvent({ url: 'https://example.com/article' }));
      const body = JSON.parse(result.body);

      expect(body.title).toBe('Untitled');
    });
  });
});
