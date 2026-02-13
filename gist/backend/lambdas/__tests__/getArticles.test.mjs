import { jest } from '@jest/globals';

// Mock env
process.env.ALLOWED_ORIGIN = 'https://example.cloudfront.net';
process.env.TABLE_NAME = 'TestArticles';

// Mock DynamoDB before importing handler
const mockSend = jest.fn();

jest.unstable_mockModule('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.unstable_mockModule('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  QueryCommand: jest.fn((params) => params),
}));

const { handler } = await import('../getArticles.mjs');

function makeEvent(queryParams = {}) {
  return {
    httpMethod: 'GET',
    path: '/api/articles',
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

describe('getArticles handler', () => {
  describe('OPTIONS preflight', () => {
    it('returns 200 for OPTIONS request', async () => {
      const event = { httpMethod: 'OPTIONS' };
      const result = await handler(event);

      expect(result.statusCode).toBe(200);
    });
  });

  describe('limit validation', () => {
    it('uses default page size when no limit provided', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent());

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.Limit).toBe(20);
    });

    it('accepts valid limit within bounds', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ limit: '50' }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.Limit).toBe(50);
    });

    it('clamps limit exceeding MAX_PAGE_SIZE to default', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ limit: '999' }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.Limit).toBe(20);
    });

    it('uses default for negative limit', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ limit: '-5' }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.Limit).toBe(20);
    });

    it('uses default for non-numeric limit', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ limit: 'abc' }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.Limit).toBe(20);
    });
  });

  describe('pagination', () => {
    it('returns articles and null lastKey when no more pages', async () => {
      const articles = [{ id: '1', title: 'Test' }];
      mockSend.mockResolvedValue({ Items: articles, LastEvaluatedKey: undefined });

      const result = await handler(makeEvent());
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(200);
      expect(body.articles).toEqual(articles);
      expect(body.lastKey).toBeNull();
    });

    it('returns base64-encoded lastKey when more pages exist', async () => {
      const lastKey = { id: 'abc', pk: 'ARTICLE', createdAt: '2024-01-01' };
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: lastKey });

      const result = await handler(makeEvent());
      const body = JSON.parse(result.body);

      expect(body.lastKey).toBeTruthy();
      const decoded = JSON.parse(Buffer.from(body.lastKey, 'base64').toString());
      expect(decoded).toEqual(lastKey);
    });

    it('passes decoded lastKey as ExclusiveStartKey', async () => {
      const lastKey = { id: 'abc', pk: 'ARTICLE', createdAt: '2024-01-01' };
      const encoded = Buffer.from(JSON.stringify(lastKey)).toString('base64');
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ lastKey: encoded }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.ExclusiveStartKey).toEqual(lastKey);
    });

    it('ignores malformed lastKey gracefully', async () => {
      mockSend.mockResolvedValue({ Items: [], LastEvaluatedKey: undefined });

      await handler(makeEvent({ lastKey: 'not-valid-base64!!!' }));

      const queryParams = mockSend.mock.calls[0][0];
      expect(queryParams.ExclusiveStartKey).toBeUndefined();
    });
  });

  describe('error handling', () => {
    it('returns 500 with generic message on DynamoDB error', async () => {
      mockSend.mockRejectedValue(new Error('DynamoDB throttled'));

      const result = await handler(makeEvent());
      const body = JSON.parse(result.body);

      expect(result.statusCode).toBe(500);
      expect(body.error).toBe('Failed to retrieve articles');
    });
  });
});
