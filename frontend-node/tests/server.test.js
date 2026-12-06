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

test("GET /api/health, POST /api/chat, GET chat history, and /metrics", async () => {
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

    const historyRes = await fetch(`${baseUrl}/api/reports/d1/chat`);
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.equal(historyJson.messages.length, 2);
    assert.equal(historyJson.messages[0].content, "Status?");
    assert.equal(historyJson.messages[1].content, "Normal");

    const metricsRes = await fetch(`${baseUrl}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /medinsight_node_chat_queries_total/);
  } finally {
    server.close();
  }
});

test("PDF upload and retrieval work with mocked S3 storage", async () => {
  const s3Store = new Map();
  const mockS3 = {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === "PutObjectCommand") {
        s3Store.set(cmd.input.Key, Buffer.isBuffer(cmd.input.Body) ? cmd.input.Body : Buffer.from(cmd.input.Body));
        return {};
      }
      if (name === "ListObjectsV2Command") {
        const Contents = [];
        for (const [Key, buf] of s3Store.entries()) {
          if (Key.startsWith(cmd.input.Prefix)) {
            Contents.push({ Key, Size: buf.length, LastModified: new Date() });
          }
        }
        return { Contents };
      }
      if (name === "GetObjectCommand") {
        const buf = s3Store.get(cmd.input.Key);
        if (!buf) {
          const err = new Error("Not found");
          err.name = "NoSuchKey";
          throw err;
        }
        return {
          Body: {
            transformToString: async () => buf.toString("utf-8"),
            transformToByteArray: async () => new Uint8Array(buf),
          },
        };
      }
      throw new Error(`Unexpected S3 command: ${name}`);
    },
  };

  const mockFetch = async (url) => {
    if (url.endsWith("/index")) {
      return new Response(
        JSON.stringify({ total_pages: 2, total_chunks: 5, indexing_seconds: 0.4 }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ answer: "Stored in S3", sources: [] }), { status: 200 });
  };

  const app = createApp({
    ragServiceUrl: "http://rag.local",
    fetchImpl: mockFetch,
    s3Bucket: "test-bucket",
    s3Client: mockS3,
  });
  const { server, baseUrl } = await startServer(app);

  try {
    const form = new FormData();
    const fakePdf = Buffer.from("%PDF-1.4 sample content");
    form.append("file", new Blob([fakePdf], { type: "application/pdf" }), "report.pdf");

    const uploadRes = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: form });
    assert.equal(uploadRes.status, 200);
    const uploaded = await uploadRes.json();
    assert.ok(uploaded.doc_id);

    const pdfRes = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}/pdf`);
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
    const downloaded = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(downloaded.toString("utf-8"), "%PDF-1.4 sample content");

    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id: uploaded.doc_id, question: "Check?" }),
    });
    assert.equal(chatRes.status, 200);

    const historyRes = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}/chat`);
    const historyJson = await historyRes.json();
    assert.equal(historyJson.messages.length, 2);
    assert.ok(s3Store.has(`chats/${uploaded.doc_id}.json`));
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
