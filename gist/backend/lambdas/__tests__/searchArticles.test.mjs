import { jest } from '@jest/globals';

process.env.ALLOWED_ORIGIN = 'https://example.cloudfront.net';
process.env.TABLE_NAME = 'TestArticles';

const mockSend = jest.fn();

jest.unstable_mockModule('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.unstable_mockModule('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  ScanCommand: jest.fn((params) => params),
}));

const { handler } = await import('../searchArticles.mjs');

function makeEvent(queryParams = {}) {
  return {
    httpMethod: 'GET',
    path: '/api/search',
    requestContext: { requestId: 'test-req' },
    queryStringParameters: Object.keys(queryParams).length ? queryParams : null,
  };
}

beforeEach(() => {
  mockSend.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('searchArticles handler', () => {
  describe('OPTIONS preflight', () => {
    it('returns 200 for OPTIONS request', async () => {
      const result = await handler({ httpMethod: 'OPTIONS' });
      expect(result.statusCode).toBe(200);
    });
  });

  describe('query validation', () => {
    it('rejects missing query parameter', async () => {
      const result = await handler(makeEvent());
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/at least 2 characters/);
    });

    it('rejects empty query string', async () => {
      const result = await handler(makeEvent({ q: '' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
      expect(body.error).toMatch(/at least 2 characters/);
    });

    it('rejects single-character query', async () => {
      const result = await handler(makeEvent({ q: 'a' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
    });

    it('rejects whitespace-only query', async () => {
      const result = await handler(makeEvent({ q: '   ' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(400);
    });

    it('accepts valid 2-character query', async () => {
      mockSend.mockResolvedValue({ Items: [] });

      const result = await handler(makeEvent({ q: 'ai' }));
      expect(result.statusCode).toBe(200);
    });

    it('truncates query exceeding MAX_QUERY_LENGTH', async () => {
      const longQuery = 'a'.repeat(300);
      mockSend.mockResolvedValue({ Items: [] });

      await handler(makeEvent({ q: longQuery }));

      const scanParams = mockSend.mock.calls[0][0];
      expect(scanParams.ExpressionAttributeValues[':query'].length).toBeLessThanOrEqual(200);
    });
  });

  describe('search results', () => {
    it('returns matching articles sorted by createdAt descending', async () => {
      const articles = [
        { id: '1', title: 'Old', createdAt: '2024-01-01T00:00:00Z' },
        { id: '2', title: 'New', createdAt: '2024-06-01T00:00:00Z' },
      ];
      mockSend.mockResolvedValue({ Items: articles });

      const result = await handler(makeEvent({ q: 'test' }));
      const body = JSON.parse(result.body);

      expect(body.articles[0].id).toBe('2');
      expect(body.articles[1].id).toBe('1');
    });

    it('limits results to MAX_RESULTS (50)', async () => {
      const manyArticles = Array.from({ length: 60 }, (_, i) => ({
        id: String(i),
        title: `Article ${i}`,
        createdAt: `2024-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      }));
      mockSend.mockResolvedValue({ Items: manyArticles });

      const result = await handler(makeEvent({ q: 'article' }));
      const body = JSON.parse(result.body);

      expect(body.articles.length).toBe(50);
    });

    it('returns original query in response', async () => {
      mockSend.mockResolvedValue({ Items: [] });

      const result = await handler(makeEvent({ q: 'testing' }));
      const body = JSON.parse(result.body);

      expect(body.query).toBe('testing');
    });

    it('paginates through DynamoDB scan results', async () => {
      mockSend
        .mockResolvedValueOnce({
          Items: [{ id: '1', title: 'Page 1', createdAt: '2024-01-01T00:00:00Z' }],
          LastEvaluatedKey: { id: '1' },
        })
        .mockResolvedValueOnce({
          Items: [{ id: '2', title: 'Page 2', createdAt: '2024-02-01T00:00:00Z' }],
          LastEvaluatedKey: undefined,
        });

      const result = await handler(makeEvent({ q: 'page' }));
      const body = JSON.parse(result.body);

      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(body.articles.length).toBe(2);
    });
  });

  describe('error handling', () => {
    it('returns 500 with generic message on DynamoDB error', async () => {
      mockSend.mockRejectedValue(new Error('Scan throttled'));

      const result = await handler(makeEvent({ q: 'test' }));
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(500);
      expect(body.error).toBe('Search failed');
    });
  });
});
