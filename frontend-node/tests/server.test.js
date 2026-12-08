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

function extractDeviceCookie(res) {
  const raw = res.headers.get("set-cookie");
  assert.ok(raw, "Expected Set-Cookie header");
  return raw.split(";")[0];
}

test("GET /api/health, upload, chat, chat history, delete report, and /metrics (local memory)", async () => {
  const deletedRagIds = [];
  const mockFetch = async (url, init = {}) => {
    if (url.endsWith("/health")) {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    if (url.endsWith("/index")) {
      return new Response(
        JSON.stringify({ total_pages: 1, total_chunks: 3, indexing_seconds: 0.2 }),
        { status: 200 }
      );
    }
    if (url.endsWith("/query")) {
      return new Response(
        JSON.stringify({ answer: "Normal", sources: [{ page: 1, snippet: "Normal" }] }),
        { status: 200 }
      );
    }
    if (url.includes("/documents/") && init.method === "DELETE") {
      deletedRagIds.push(url.split("/documents/")[1]);
      return new Response(JSON.stringify({ deleted: true }), { status: 200 });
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

    const form = new FormData();
    form.append("file", new Blob([Buffer.from("%PDF-1.4 test")], { type: "application/pdf" }), "lab.pdf");
    const uploadRes = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: form });
    assert.equal(uploadRes.status, 200);
    const deviceCookie = extractDeviceCookie(uploadRes);
    const uploaded = await uploadRes.json();

    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: deviceCookie },
      body: JSON.stringify({ doc_id: uploaded.doc_id, question: "Status?" }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.answer, "Normal");

    const historyRes = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}/chat`, {
      headers: { Cookie: deviceCookie },
    });
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.equal(historyJson.messages.length, 2);

    const deleteRes = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}`, {
      method: "DELETE",
      headers: { Cookie: deviceCookie },
    });
    assert.equal(deleteRes.status, 200);
    const deleteJson = await deleteRes.json();
    assert.equal(deleteJson.deleted, true);
    assert.equal(deletedRagIds.length, 1);

    const listAfterDelete = await fetch(`${baseUrl}/api/reports`, {
      headers: { Cookie: deviceCookie },
    });
    assert.equal(listAfterDelete.status, 200);
    assert.equal((await listAfterDelete.json()).reports.length, 0);

    const pdfAfterDelete = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}/pdf`, {
      headers: { Cookie: deviceCookie },
    });
    assert.equal(pdfAfterDelete.status, 404);

    const chatAfterDelete = await fetch(`${baseUrl}/api/reports/${uploaded.doc_id}/chat`, {
      headers: { Cookie: deviceCookie },
    });
    assert.equal(chatAfterDelete.status, 404);

    const metricsRes = await fetch(`${baseUrl}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /medinsight_node_chat_queries_total/);
    assert.match(metricsText, /medinsight_node_pdf_deletes_total/);
  } finally {
    server.close();
  }
});

test("Per-device isolation separates reports, PDFs, and chats across devices in S3", async () => {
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
      if (name === "DeleteObjectCommand") {
        s3Store.delete(cmd.input.Key);
        return {};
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
    // Device A uploads reportA.pdf
    const formA = new FormData();
    formA.append("file", new Blob([Buffer.from("%PDF-1.4 device A")], { type: "application/pdf" }), "reportA.pdf");
    const uploadA = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: formA });
    assert.equal(uploadA.status, 200);
    const cookieA = extractDeviceCookie(uploadA);
    const docA = await uploadA.json();

    // Device A chats on docA
    const chatA = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ doc_id: docA.doc_id, question: "Check A?" }),
    });
    assert.equal(chatA.status, 200);

    // Device A can list & download its own report
    const listA = await fetch(`${baseUrl}/api/reports`, { headers: { Cookie: cookieA } });
    const listAJson = await listA.json();
    assert.equal(listAJson.reports.length, 1);
    assert.equal(listAJson.reports[0].filename, "reportA.pdf");

    const pdfA = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/pdf`, { headers: { Cookie: cookieA } });
    assert.equal(pdfA.status, 200);
    assert.equal(Buffer.from(await pdfA.arrayBuffer()).toString("utf-8"), "%PDF-1.4 device A");

    // Device B (no cookie -> new device session) must NOT see Device A's report, PDF, or chat
    const listB = await fetch(`${baseUrl}/api/reports`);
    const cookieB = extractDeviceCookie(listB);
    const listBJson = await listB.json();
    assert.equal(listBJson.reports.length, 0);

    const pdfB = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/pdf`, { headers: { Cookie: cookieB } });
    assert.equal(pdfB.status, 404);

    const chatHistoryB = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/chat`, { headers: { Cookie: cookieB } });
    assert.equal(chatHistoryB.status, 404);

    const queryB = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ doc_id: docA.doc_id, question: "Steal A?" }),
    });
    assert.equal(queryB.status, 404);

    // Device B cannot delete Device A's chat history
    const delB = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/chat`, {
      method: "DELETE",
      headers: { Cookie: cookieB },
    });
    assert.equal(delB.status, 404);

    // Device A can delete its own chat history without deleting the PDF
    const delA = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/chat`, {
      method: "DELETE",
      headers: { Cookie: cookieA },
    });
    assert.equal(delA.status, 200);
    const delAJson = await delA.json();
    assert.equal(delAJson.deleted, true);

    const historyAfterDel = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/chat`, {
      headers: { Cookie: cookieA },
    });
    const historyAfterDelJson = await historyAfterDel.json();
    assert.equal(historyAfterDelJson.messages.length, 0);

    // PDF is still intact in S3 after clearing chat history
    const pdfAfterDel = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/pdf`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(pdfAfterDel.status, 200);

    // Device B cannot delete Device A's PDF report
    const delReportB = await fetch(`${baseUrl}/api/reports/${docA.doc_id}`, {
      method: "DELETE",
      headers: { Cookie: cookieB },
    });
    assert.equal(delReportB.status, 404);

    // Device A can delete its own PDF report (removes PDF & chat from S3)
    const delReportA = await fetch(`${baseUrl}/api/reports/${docA.doc_id}`, {
      method: "DELETE",
      headers: { Cookie: cookieA },
    });
    assert.equal(delReportA.status, 200);
    const delReportAJson = await delReportA.json();
    assert.equal(delReportAJson.deleted, true);
    assert.equal(delReportAJson.doc_id, docA.doc_id);

    const listAfterDelA = await fetch(`${baseUrl}/api/reports`, { headers: { Cookie: cookieA } });
    assert.equal((await listAfterDelA.json()).reports.length, 0);

    const pdfAfterDelA = await fetch(`${baseUrl}/api/reports/${docA.doc_id}/pdf`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(pdfAfterDelA.status, 404);
    assert.equal(s3Store.size, 0);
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
