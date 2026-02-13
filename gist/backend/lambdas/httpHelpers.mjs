const corsHeaders = {
  "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export function respond(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...corsHeaders },
    body: JSON.stringify(body),
  };
}

export function isOptionsRequest(event) {
  return (
    event.requestContext?.http?.method === "OPTIONS" ||
    event.httpMethod === "OPTIONS"
  );
}

export function getRequestId(event) {
  return event.requestContext?.requestId || "unknown";
}

export function logRequest(event) {
  const requestId = getRequestId(event);
  const method = event.requestContext?.http?.method || event.httpMethod;
  const path = event.requestContext?.http?.path || event.path;
  const sourceIp = event.requestContext?.http?.sourceIp ||
    event.requestContext?.identity?.sourceIp;

  console.log(JSON.stringify({
    level: "INFO",
    message: "request_received",
    requestId,
    method,
    path,
    sourceIp,
  }));

  return requestId;
}

export function logError(requestId, message, details) {
  console.error(JSON.stringify({
    level: "ERROR",
    message,
    requestId,
    ...details,
  }));
}
