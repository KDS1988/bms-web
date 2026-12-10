const workerOrigin = "https://bms-web.dmitry-korneev88.workers.dev";
const boardOrigin = "https://kds1988.github.io";
const requestHeaderNames = [
  "accept",
  "authorization",
  "content-type",
  "origin",
  "access-control-request-headers",
  "access-control-request-method",
];
const responseHeaderNames = [
  "cache-control",
  "content-type",
  "retry-after",
  "vary",
  "access-control-allow-origin",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-max-age",
];

function selectHeaders(source, names) {
  const headers = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

function errorResponse(status, error) {
  return Response.json({ error }, {
    status,
    headers: {
      "access-control-allow-origin": boardOrigin,
      "cache-control": "no-store",
    },
  });
}

export default async function proxyBmsApi(request) {
  const { pathname, search } = new URL(request.url);
  if (pathname !== "/health" && !pathname.startsWith("/api/")) {
    return errorResponse(404, "Нет такого адреса API");
  }

  const upstream = new URL(workerOrigin);
  upstream.pathname = pathname;
  upstream.search = search;

  try {
    const response = await fetch(upstream, {
      method: request.method,
      headers: selectHeaders(request.headers, requestHeaderNames),
      body: request.body,
      redirect: "manual",
      signal: request.signal,
    });
    return new Response(response.body, {
      status: response.status,
      headers: selectHeaders(response.headers, responseHeaderNames),
    });
  } catch {
    return errorResponse(502, "Нет ответа от API BMS Web");
  }
}
