const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { createApp } = require("../server");

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("GET /api/health and /metrics respond cleanly", async () => {
  const mockFetch = async (url) => {
    if (url.endsWith("/health")) {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    if (url.endsWith("/query")) {
      return new Response(
        JSON.stringify({ answer: "Normal", sources: [{ page: 1, snippet: "Normal" }] }),
        { status: 200 }
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const app = createApp({ ragServiceUrl: "http://rag.local", fetchImpl: mockFetch, s3Bucket: "" });
  const { server, baseUrl } = await startServer(app);

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.rag.status, "ok");

    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id: "d1", question: "Status?" }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.answer, "Normal");

    const metricsRes = await fetch(`${baseUrl}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /medinsight_node_chat_queries_total/);
  } finally {
    server.close();
  }
});

test("POST /api/chat validates missing fields", async () => {
  const app = createApp({ ragServiceUrl: "http://rag.local", s3Bucket: "" });
  const { server, baseUrl } = await startServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id: "" }),
    });
    assert.equal(res.status, 400);
  } finally {
    server.close();
  }
});
