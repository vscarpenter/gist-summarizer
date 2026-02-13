import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { respond, isOptionsRequest, logRequest, logError } from "./httpHelpers.mjs";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const GSI_NAME = "createdAt-index";

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient());

function decodeLastKey(encodedKey) {
  if (!encodedKey) return undefined;

  try {
    return JSON.parse(Buffer.from(encodedKey, "base64").toString("utf-8"));
  } catch (error) {
    console.error("Failed to decode lastKey:", { encodedKey, error: error.message });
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
  if (isOptionsRequest(event)) {
    return respond(200, {});
  }

  const requestId = logRequest(event);

  const queryParams = event.queryStringParameters || {};
  const rawLimit = parseInt(queryParams.limit, 10);
  const limit = (rawLimit > 0 && rawLimit <= MAX_PAGE_SIZE) ? rawLimit : DEFAULT_PAGE_SIZE;
  const exclusiveStartKey = decodeLastKey(queryParams.lastKey);

  try {
    const result = await queryArticles(limit, exclusiveStartKey);

    return respond(200, {
      articles: result.Items || [],
      lastKey: encodeLastKey(result.LastEvaluatedKey),
    });
  } catch (error) {
    logError(requestId, "dynamodb_query_failed", { error: error.message });
    return respond(500, { error: "Failed to retrieve articles" });
  }
}
