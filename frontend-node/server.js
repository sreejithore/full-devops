const crypto = require("crypto");
const path = require("path");
const express = require("express");
const multer = require("multer");
const client = require("prom-client");
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} = require("@aws-sdk/client-s3");

function createMetricsRegistry() {
  const register = new client.Registry();
  client.collectDefaultMetrics({ register, prefix: "medinsight_node_" });

  const httpRequestsTotal = new client.Counter({
    name: "medinsight_node_http_requests_total",
    help: "Total HTTP requests handled by Node.js gateway",
    labelNames: ["method", "route", "status"],
    registers: [register],
  });

  const pdfUploadsTotal = new client.Counter({
    name: "medinsight_node_pdf_uploads_total",
    help: "Total medical PDFs uploaded",
    labelNames: ["storage"],
    registers: [register],
  });

  const chatQueriesTotal = new client.Counter({
    name: "medinsight_node_chat_queries_total",
    help: "Total clinical Q&A queries sent to Python RAG service",
    labelNames: ["status"],
    registers: [register],
  });

  const requestDuration = new client.Histogram({
    name: "medinsight_node_request_duration_seconds",
    help: "Duration of HTTP requests in seconds",
    labelNames: ["method", "route"],
    registers: [register],
  });

  return { register, httpRequestsTotal, pdfUploadsTotal, chatQueriesTotal, requestDuration };
}

function sanitizeDocId(docId) {
  return String(docId || "").replace(/[^a-zA-Z0-9_-]/g, "");
}

function createApp(options = {}) {
  const ragServiceUrl = (options.ragServiceUrl || process.env.RAG_SERVICE_URL || "http://localhost:8000").replace(/\/$/, "");
  const s3Bucket = (options.s3Bucket ?? process.env.S3_BUCKET ?? "").trim();
  const awsRegion = (options.awsRegion || process.env.AWS_REGION || "ap-south-1").trim();
  const fetchImpl = options.fetchImpl || fetch;

  const s3Client =
    options.s3Client || (s3Bucket ? new S3Client({ region: awsRegion }) : null);

  const localReports = [];
  const localPdfBuffers = new Map();
  const localChats = new Map();
  const metrics = createMetricsRegistry();

  async function readChatHistory(docId) {
    const safeId = sanitizeDocId(docId);
    if (!safeId) return [];

    if (s3Client && s3Bucket) {
      try {
        const res = await s3Client.send(
          new GetObjectCommand({ Bucket: s3Bucket, Key: `chats/${safeId}.json` })
        );
        const text = await res.Body.transformToString("utf-8");
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : [];
      } catch (err) {
        if (err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404) {
          return [];
        }
        return localChats.get(safeId) || [];
      }
    }
    return localChats.get(safeId) || [];
  }

  async function saveChatHistory(docId, messages) {
    const safeId = sanitizeDocId(docId);
    if (!safeId) return;

    localChats.set(safeId, messages);
    if (s3Client && s3Bucket) {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: s3Bucket,
          Key: `chats/${safeId}.json`,
          Body: JSON.stringify(messages),
          ContentType: "application/json",
        })
      );
    }
  }

  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // Prometheus HTTP instrumentation middleware
  app.use((req, res, next) => {
    if (req.path === "/metrics") {
      return next();
    }
    const end = metrics.requestDuration.startTimer({ method: req.method, route: req.path });
    res.on("finish", () => {
      end();
      metrics.httpRequestsTotal.inc({
        method: req.method,
        route: req.route?.path || req.path,
        status: String(res.statusCode),
      });
    });
    next();
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const isPdf =
        file.mimetype === "application/pdf" ||
        file.originalname.toLowerCase().endsWith(".pdf");
      cb(isPdf ? null : new Error("Only PDF files are allowed."), isPdf);
    },
  });

  app.use(express.static(path.join(__dirname, "public")));

  app.get("/metrics", async (_req, res) => {
    res.set("Content-Type", metrics.register.contentType);
    res.end(await metrics.register.metrics());
  });

  app.get("/api/health", async (_req, res) => {
    let ragStatus = { status: "unreachable" };
    try {
      const ragRes = await fetchImpl(`${ragServiceUrl}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (ragRes.ok) {
        ragStatus = await ragRes.json();
      } else {
        ragStatus = { status: "error", code: ragRes.status };
      }
    } catch (err) {
      ragStatus = { status: "unreachable", error: err.message };
    }

    res.json({
      status: "ok",
      service: "medinsight-frontend-node",
      s3Enabled: Boolean(s3Bucket),
      ragServiceUrl,
      rag: ragStatus,
    });
  });

  app.get("/api/reports", async (_req, res) => {
    if (s3Client && s3Bucket) {
      try {
        const listed = await s3Client.send(
          new ListObjectsV2Command({ Bucket: s3Bucket, Prefix: "uploads/" })
        );
        const reports = (listed.Contents || [])
          .filter((item) => item.Key && item.Key.endsWith(".pdf"))
          .sort((a, b) => new Date(b.LastModified || 0) - new Date(a.LastModified || 0))
          .map((item) => {
            const parts = item.Key.split("/");
            return {
              doc_id: parts[1] || item.Key,
              filename: parts.slice(2).join("/") || item.Key,
              size_bytes: item.Size,
              last_modified: item.LastModified,
              storage: "s3",
            };
          });
        return res.json({ reports });
      } catch (err) {
        return res.status(500).json({ error: `Failed to list S3 reports: ${err.message}` });
      }
    }

    return res.json({ reports: localReports });
  });

  app.get("/api/reports/:docId/chat", async (req, res) => {
    const safeId = sanitizeDocId(req.params.docId);
    if (!safeId) {
      return res.status(400).json({ error: "Invalid document ID." });
    }
    try {
      const messages = await readChatHistory(safeId);
      return res.json({ doc_id: safeId, messages });
    } catch (err) {
      return res.status(500).json({ error: `Failed to load chat history: ${err.message}` });
    }
  });

  app.get("/api/reports/:docId/pdf", async (req, res) => {
    const safeId = sanitizeDocId(req.params.docId);
    if (!safeId) {
      return res.status(400).json({ error: "Invalid document ID." });
    }
    const disposition = req.query.download === "1" ? "attachment" : "inline";

    if (s3Client && s3Bucket) {
      try {
        const listed = await s3Client.send(
          new ListObjectsV2Command({ Bucket: s3Bucket, Prefix: `uploads/${safeId}/` })
        );
        const pdfObj = (listed.Contents || []).find((o) => o.Key && o.Key.endsWith(".pdf"));
        if (!pdfObj) {
          return res.status(404).json({ error: "PDF not found in S3 storage." });
        }

        const filename = path.basename(pdfObj.Key);
        const obj = await s3Client.send(
          new GetObjectCommand({ Bucket: s3Bucket, Key: pdfObj.Key })
        );
        const bytes = await obj.Body.transformToByteArray();

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `${disposition}; filename="${filename}"`);
        return res.send(Buffer.from(bytes));
      } catch (err) {
        return res.status(500).json({ error: `Failed to retrieve PDF from S3: ${err.message}` });
      }
    }

    const localEntry = localPdfBuffers.get(safeId);
    if (!localEntry) {
      return res.status(404).json({ error: "PDF not found in local memory." });
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disposition}; filename="${localEntry.filename}"`);
    return res.send(localEntry.buffer);
  });

  app.post("/api/upload", upload.single("file"), async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Please upload a valid PDF file." });
    }

    const docId = crypto.randomUUID();
    const safeName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, "_");
    const s3Key = `uploads/${docId}/${safeName}`;

    try {
      if (s3Client && s3Bucket) {
        await s3Client.send(
          new PutObjectCommand({
            Bucket: s3Bucket,
            Key: s3Key,
            Body: req.file.buffer,
            ContentType: "application/pdf",
          })
        );
        metrics.pdfUploadsTotal.inc({ storage: "s3" });
      } else {
        localPdfBuffers.set(docId, { filename: safeName, buffer: req.file.buffer });
        if (localPdfBuffers.size > 20) {
          const oldestKey = localPdfBuffers.keys().next().value;
          localPdfBuffers.delete(oldestKey);
        }
        metrics.pdfUploadsTotal.inc({ storage: "memory" });
      }

      const formData = new FormData();
      formData.append("doc_id", docId);
      formData.append(
        "file",
        new Blob([req.file.buffer], { type: "application/pdf" }),
        safeName
      );

      const ragRes = await fetchImpl(`${ragServiceUrl}/index`, {
        method: "POST",
        body: formData,
      });

      const ragBody = await ragRes.json();
      if (!ragRes.ok) {
        return res.status(ragRes.status).json({ error: ragBody.detail || "RAG indexing failed." });
      }

      const reportInfo = {
        doc_id: docId,
        filename: safeName,
        total_pages: ragBody.total_pages,
        total_chunks: ragBody.total_chunks,
        indexing_seconds: ragBody.indexing_seconds,
        storage: s3Bucket ? "s3" : "local-memory",
        uploaded_at: new Date().toISOString(),
      };
      localReports.unshift(reportInfo);
      if (localReports.length > 20) localReports.pop();

      return res.json(reportInfo);
    } catch (err) {
      return res.status(502).json({ error: `Upload/indexing error: ${err.message}` });
    }
  });

  app.post("/api/chat", async (req, res) => {
    const { doc_id: rawDocId, question } = req.body || {};
    const docId = sanitizeDocId(rawDocId);
    const trimmedQuestion = String(question || "").trim();

    if (!docId || !trimmedQuestion) {
      return res.status(400).json({ error: "Both doc_id and question are required." });
    }

    try {
      const ragRes = await fetchImpl(`${ragServiceUrl}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doc_id: docId, question: trimmedQuestion }),
      });

      const ragBody = await ragRes.json();
      if (!ragRes.ok) {
        metrics.chatQueriesTotal.inc({ status: "error" });
        return res.status(ragRes.status).json({ error: ragBody.detail || "RAG query failed." });
      }

      const existing = await readChatHistory(docId);
      const now = new Date().toISOString();
      const updated = [
        ...existing,
        { role: "user", content: trimmedQuestion, timestamp: now },
        {
          role: "assistant",
          content: ragBody.answer,
          sources: ragBody.sources || [],
          timestamp: now,
        },
      ];
      await saveChatHistory(docId, updated);

      metrics.chatQueriesTotal.inc({ status: "success" });
      return res.json(ragBody);
    } catch (err) {
      metrics.chatQueriesTotal.inc({ status: "error" });
      return res.status(502).json({ error: `RAG service error: ${err.message}` });
    }
  });

  // Multer error handler
  app.use((err, _req, res, _next) => {
    res.status(400).json({ error: err.message || "Bad request" });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, "0.0.0.0", () => {
    console.log(`MedInsight Node.js UI/Gateway listening on http://0.0.0.0:${port}`);
  });
}

module.exports = { createApp };
