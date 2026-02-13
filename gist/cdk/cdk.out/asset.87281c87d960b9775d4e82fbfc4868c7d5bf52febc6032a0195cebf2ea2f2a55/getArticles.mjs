import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

const DEFAULT_PAGE_SIZE = 20;
const GSI_NAME = "createdAt-index";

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

function decodeLastKey(encodedKey) {
  if (!encodedKey) return undefined;

  try {
    return JSON.parse(Buffer.from(encodedKey, "base64").toString("utf-8"));
  } catch {
    return undefined;
  }
}

function encodeLastKey(lastEvaluatedKey) {
  if (!lastEvaluatedKey) return null;
  return Buffer.from(JSON.stringify(lastEvaluatedKey)).toString("base64");
}

async function queryArticles(limit, exclusiveStartKey) {
  const params = {
    TableName: process.env.TABLE_NAME,
    IndexName: GSI_NAME,
    KeyConditionExpression: "pk = :pk",
    ExpressionAttributeValues: { ":pk": "ARTICLE" },
    ScanIndexForward: false,
    Limit: limit,
  };

  if (exclusiveStartKey) {
    params.ExclusiveStartKey = exclusiveStartKey;
  }

  return dynamoClient.send(new QueryCommand(params));
}

export async function handler(event) {
  if (event.requestContext?.http?.method === "OPTIONS" || event.httpMethod === "OPTIONS") {
    return respond(200, {});
  }

  const queryParams = event.queryStringParameters || {};
  const limit = parseInt(queryParams.limit, 10) || DEFAULT_PAGE_SIZE;
  const exclusiveStartKey = decodeLastKey(queryParams.lastKey);

  try {
    const result = await queryArticles(limit, exclusiveStartKey);

    return respond(200, {
      articles: result.Items || [],
      lastKey: encodeLastKey(result.LastEvaluatedKey),
    });
  } catch (error) {
    return respond(500, { error: error.message });
  }
}
