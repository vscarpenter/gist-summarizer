import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { respond, isOptionsRequest, logRequest, logError } from "./httpHelpers.mjs";

const MAX_RESULTS = 50;
const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 200;

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient());

function sortByCreatedAtDescending(articles) {
  return articles.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function scanForMatchingArticles(searchQuery) {
  const params = {
    TableName: process.env.TABLE_NAME,
    FilterExpression: "contains(searchText, :query)",
    ExpressionAttributeValues: { ":query": searchQuery.toLowerCase() },
  };

  // Scan can paginate internally -- collect all matching items
  const allItems = [];
  let lastEvaluatedKey;

  do {
    if (lastEvaluatedKey) {
      params.ExclusiveStartKey = lastEvaluatedKey;
    }

    const result = await dynamoClient.send(new ScanCommand(params));
    allItems.push(...(result.Items || []));
    lastEvaluatedKey = result.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  return allItems;
}

export async function handler(event) {
  if (isOptionsRequest(event)) {
    return respond(200, {});
  }

  const requestId = logRequest(event);

  const queryParams = event.queryStringParameters || {};
  const searchQuery = queryParams.q?.trim().slice(0, MAX_QUERY_LENGTH);

  if (!searchQuery || searchQuery.length < MIN_QUERY_LENGTH) {
    return respond(400, {
      error: `Search query must be at least ${MIN_QUERY_LENGTH} characters`,
    });
  }

  try {
    const matchingArticles = await scanForMatchingArticles(searchQuery);
    const sorted = sortByCreatedAtDescending(matchingArticles);
    const limited = sorted.slice(0, MAX_RESULTS);

    return respond(200, {
      articles: limited,
      query: queryParams.q,
    });
  } catch (error) {
    logError(requestId, "search_scan_failed", { query: searchQuery, error: error.message });
    return respond(500, { error: "Search failed" });
  }
}
