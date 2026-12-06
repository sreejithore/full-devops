const pdfInput = document.getElementById("pdfInput");
const dropzone = document.getElementById("dropzone");
const dropzoneTitle = document.getElementById("dropzoneTitle");
const pipelineProgress = document.getElementById("pipelineProgress");
const uploadStatus = document.getElementById("uploadStatus");
const chatMessages = document.getElementById("chatMessages");
const welcomeStage = document.getElementById("welcomeStage");
const heroUploadBtn = document.getElementById("heroUploadBtn");
const chatForm = document.getElementById("chatForm");
const questionInput = document.getElementById("questionInput");
const sendBtn = document.getElementById("sendBtn");
const quickPrompts = document.getElementById("quickPrompts");
const reportsList = document.getElementById("reportsList");
const refreshReportsBtn = document.getElementById("refreshReportsBtn");
const activeDocBar = document.getElementById("activeDocBar");
const activeDocName = document.getElementById("activeDocName");
const activeDocMetrics = document.getElementById("activeDocMetrics");

const ragStatusPill = document.getElementById("ragStatusPill");
const ragDot = document.getElementById("ragDot");
const ragStatusText = document.getElementById("ragStatusText");
const s3StatusText = document.getElementById("s3StatusText");
const modelText = document.getElementById("modelText");

let activeDocId = null;
const reportMetadataMap = new Map();

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatClinicalMarkdown(rawText) {
  const escaped = escapeHtml(rawText);
  const lines = escaped.split(/\r?\n/);
  const htmlParts = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);

    if (bulletMatch) {
      if (!inList) {
        htmlParts.push("<ul>");
        inList = true;
      }
      htmlParts.push(`<li>${applyInlineFormatting(bulletMatch[1])}</li>`);
    } else {
      if (inList) {
        htmlParts.push("</ul>");
        inList = false;
      }
      if (trimmed) {
        htmlParts.push(`<p>${applyInlineFormatting(trimmed)}</p>`);
      }
    }
  }

  if (inList) htmlParts.push("</ul>");
  return htmlParts.join("");
}

function applyInlineFormatting(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[(Source\s+)?Page\s+(\d+)\]/gi, '<span class="cite-inline">Page $2</span>');
}

async function refreshHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    const ragOk = data.rag && data.rag.status === "ok";

    ragStatusPill.className = `telemetry-pill ${ragOk ? "online" : "offline"}`;
    ragDot.className = `pulse-dot ${ragOk ? "online" : "offline"}`;
    ragStatusText.textContent = ragOk ? "ONNX + FAISS Ready" : "RAG Offline";

    s3StatusText.textContent = data.s3Enabled ? "AWS S3 Active" : "Local Cache";
    if (data.rag && data.rag.gemini_model) {
      modelText.textContent = data.rag.gemini_model;
    }
  } catch {
    ragStatusPill.className = "telemetry-pill offline";
    ragDot.className = "pulse-dot offline";
    ragStatusText.textContent = "Gateway Offline";
  }
}

async function refreshReports() {
  try {
    const res = await fetch("/api/reports");
    const { reports = [] } = await res.json();
    if (!reports.length) {
      reportsList.innerHTML = '<li class="empty-list">No reports indexed yet.</li>';
      return;
    }

    reportsList.innerHTML = "";
    reports.forEach((r) => {
      if (!reportMetadataMap.has(r.doc_id) || r.total_pages) {
        reportMetadataMap.set(r.doc_id, { ...reportMetadataMap.get(r.doc_id), ...r });
      }
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `report-item ${r.doc_id === activeDocId ? "active" : ""}`;
      btn.innerHTML = `
        <span class="report-name" title="${escapeHtml(r.filename)}">📄 ${escapeHtml(r.filename)}</span>
        <span class="storage-tag">${escapeHtml(r.storage === "s3" ? "S3" : "LOCAL")}</span>
      `;
      btn.onclick = () => selectDocument(r.doc_id, r.filename);
      li.appendChild(btn);
      reportsList.appendChild(li);
    });
  } catch {
    // Ignore transient list errors
  }
}

function selectDocument(docId, filename) {
  activeDocId = docId;
  dropzoneTitle.textContent = `Loaded: ${filename}`;
  questionInput.disabled = false;
  questionInput.placeholder = `Ask clinical questions about ${filename}...`;
  sendBtn.disabled = false;
  quickPrompts.classList.remove("hidden");

  // Update active doc bar
  const meta = reportMetadataMap.get(docId) || {};
  activeDocName.textContent = filename;
  const chips = [];
  if (meta.total_pages) chips.push(`${meta.total_pages} page(s)`);
  if (meta.total_chunks) chips.push(`${meta.total_chunks} chunks`);
  if (meta.indexing_seconds !== undefined) chips.push(`${meta.indexing_seconds}s index`);
  if (meta.storage) chips.push(meta.storage === "s3" ? "Stored in S3" : "Local Memory");
  activeDocMetrics.innerHTML = chips.map((c) => `<span class="metric-chip">${escapeHtml(c)}</span>`).join("");
  activeDocBar.classList.remove("hidden");

  // Clear welcome stage and seed status insight
  chatMessages.innerHTML = "";
  appendInsightCard(
    `Report **${filename}** is indexed and ready for clinical analysis. Use the suggested queries below or ask your own question.`,
    [],
    false
  );
  refreshReports();
}

function appendUserQuery(question) {
  if (welcomeStage && welcomeStage.parentNode) {
    welcomeStage.remove();
  }
  const wrapper = document.createElement("div");
  wrapper.className = "entry user";
  const pill = document.createElement("div");
  pill.className = "user-pill";
  pill.textContent = question;
  wrapper.appendChild(pill);
  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendThinkingIndicator() {
  const wrapper = document.createElement("div");
  wrapper.className = "entry";
  wrapper.innerHTML = `
    <div class="thinking-card">
      <div class="wave-bars"><span></span><span></span><span></span><span></span></div>
      <span>Searching FAISS vectors &amp; synthesizing with Gemini...</span>
    </div>
  `;
  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return wrapper;
}

function appendInsightCard(answerText, sources = [], isError = false) {
  if (welcomeStage && welcomeStage.parentNode) {
    welcomeStage.remove();
  }

  const wrapper = document.createElement("div");
  wrapper.className = "entry";

  const card = document.createElement("div");
  card.className = `insight-card ${isError ? "error-card" : ""}`;

  const header = document.createElement("div");
  header.className = "insight-header";
  header.innerHTML = `
    <span class="insight-title">${isError ? "⚠️ Analysis Alert" : "🧬 Clinical Insight"}</span>
    <button type="button" class="copy-btn">Copy</button>
  `;
  const copyBtn = header.querySelector(".copy-btn");
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(answerText);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1500);
    } catch {
      copyBtn.textContent = "Failed";
    }
  });

  const body = document.createElement("div");
  body.className = "insight-body";
  body.innerHTML = formatClinicalMarkdown(answerText);

  card.appendChild(header);
  card.appendChild(body);

  if (sources && sources.length) {
    const citBlock = document.createElement("div");
    citBlock.className = "citations-block";
    citBlock.innerHTML = '<div class="citations-label">Verified Source Excerpts (Click to inspect)</div>';

    const chipsRow = document.createElement("div");
    chipsRow.className = "citation-chips";
    const drawer = document.createElement("div");
    drawer.className = "snippet-drawer hidden";

    sources.forEach((src, idx) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "citation-chip";
      chip.textContent = `Page ${src.page} • Excerpt ${idx + 1}`;
      chip.addEventListener("click", () => {
        const wasActive = chip.classList.contains("active");
        chipsRow.querySelectorAll(".citation-chip").forEach((c) => c.classList.remove("active"));
        if (wasActive) {
          drawer.classList.add("hidden");
        } else {
          chip.classList.add("active");
          drawer.textContent = `[Page ${src.page}] ${src.snippet}...`;
          drawer.classList.remove("hidden");
        }
      });
      chipsRow.appendChild(chip);
    });

    citBlock.appendChild(chipsRow);
    citBlock.appendChild(drawer);
    card.appendChild(citBlock);
  }

  wrapper.appendChild(card);
  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function setPipelineStep(activeStep) {
  pipelineProgress.classList.remove("hidden");
  pipelineProgress.querySelectorAll(".pipeline-step").forEach((el) => {
    const stepNum = Number(el.dataset.step);
    el.classList.remove("active", "done");
    if (stepNum < activeStep) el.classList.add("done");
    else if (stepNum === activeStep) el.classList.add("active");
  });
}

async function handlePdfUpload(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".pdf")) {
    uploadStatus.className = "upload-banner error";
    uploadStatus.textContent = "Only PDF files are supported.";
    uploadStatus.classList.remove("hidden");
    return;
  }

  dropzone.classList.add("uploading");
  uploadStatus.classList.add("hidden");
  setPipelineStep(1);

  const stepTimer1 = setTimeout(() => setPipelineStep(2), 550);
  const stepTimer2 = setTimeout(() => setPipelineStep(3), 1300);

  try {
    const formData = new FormData();
    formData.append("file", file);

    const res = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    clearTimeout(stepTimer1);
    clearTimeout(stepTimer2);

    if (!res.ok) {
      throw new Error(data.error || "Upload failed");
    }

    setPipelineStep(4);
    reportMetadataMap.set(data.doc_id, data);

    uploadStatus.className = "upload-banner";
    uploadStatus.textContent = `Indexed ${data.total_chunks} chunks across ${data.total_pages} page(s) in ${data.indexing_seconds}s.`;
    uploadStatus.classList.remove("hidden");

    selectDocument(data.doc_id, data.filename);
  } catch (err) {
    clearTimeout(stepTimer1);
    clearTimeout(stepTimer2);
    pipelineProgress.classList.add("hidden");
    uploadStatus.className = "upload-banner error";
    uploadStatus.textContent = `Upload failed: ${err.message}`;
    uploadStatus.classList.remove("hidden");
  } finally {
    dropzone.classList.remove("uploading");
    pdfInput.value = "";
  }
}

async function submitQuestion(question) {
  if (!question || !activeDocId) return;

  appendUserQuery(question);
  questionInput.value = "";
  questionInput.disabled = true;
  sendBtn.disabled = true;
  const thinkingNode = appendThinkingIndicator();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id: activeDocId, question }),
    });
    const data = await res.json();
    thinkingNode.remove();

    if (!res.ok) {
      throw new Error(data.error || "Query failed");
    }
    appendInsightCard(data.answer, data.sources || [], false);
  } catch (err) {
    thinkingNode.remove();
    appendInsightCard(err.message, [], true);
  } finally {
    questionInput.disabled = false;
    sendBtn.disabled = false;
    questionInput.focus();
  }
}

// Event Listeners
heroUploadBtn.addEventListener("click", () => pdfInput.click());
refreshReportsBtn.addEventListener("click", refreshReports);

pdfInput.addEventListener("change", () => {
  handlePdfUpload(pdfInput.files[0]);
});

["dragenter", "dragover"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
  });
});

dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) handlePdfUpload(file);
});

quickPrompts.addEventListener("click", (e) => {
  const chip = e.target.closest(".prompt-chip");
  if (!chip || !activeDocId) return;
  submitQuestion(chip.dataset.prompt);
});

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitQuestion(questionInput.value.trim());
});

refreshHealth();
refreshReports();
setInterval(refreshHealth, 15000);
