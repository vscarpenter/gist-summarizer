import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";

const MAX_RESULTS = 50;

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient());

const corsHeaders = {
  "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function respond(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...corsHeaders },
    body: JSON.stringify(body),
  };
}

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
  if (event.requestContext?.http?.method === "OPTIONS" || event.httpMethod === "OPTIONS") {
    return respond(200, {});
  }

  const queryParams = event.queryStringParameters || {};
  const searchQuery = queryParams.q?.trim();

  if (!searchQuery) {
    return respond(400, { error: "Missing required query parameter: q" });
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
    return respond(500, { error: error.message });
  }
}
