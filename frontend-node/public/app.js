const pdfInput = document.getElementById("pdfInput");
const uploadBtn = document.getElementById("uploadBtn");
const uploadStatus = document.getElementById("uploadStatus");
const dropzoneTitle = document.getElementById("dropzoneTitle");
const chatMessages = document.getElementById("chatMessages");
const chatForm = document.getElementById("chatForm");
const questionInput = document.getElementById("questionInput");
const sendBtn = document.getElementById("sendBtn");
const statusBadge = document.getElementById("statusBadge");
const reportsList = document.getElementById("reportsList");

let activeDocId = null;

async function refreshHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    const ragOk = data.rag && data.rag.status === "ok";
    statusBadge.textContent = ragOk
      ? `Online (${data.s3Enabled ? "S3 On" : "Local"})`
      : "RAG Service Offline";
    statusBadge.className = `badge ${ragOk ? "online" : "offline"}`;
  } catch {
    statusBadge.textContent = "Gateway Offline";
    statusBadge.className = "badge offline";
  }
}

async function refreshReports() {
  try {
    const res = await fetch("/api/reports");
    const { reports = [] } = await res.json();
    if (!reports.length) {
      reportsList.innerHTML = '<li class="muted">No reports uploaded yet.</li>';
      return;
    }
    reportsList.innerHTML = "";
    reports.forEach((r) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `report-item ${r.doc_id === activeDocId ? "active" : ""}`;
      btn.textContent = `📄 ${r.filename}`;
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
  dropzoneTitle.textContent = `Active Report: ${filename}`;
  questionInput.disabled = false;
  sendBtn.disabled = false;
  chatMessages.innerHTML = "";
  appendMessage("assistant", `Report "${filename}" is ready. Ask any question about its contents.`);
  refreshReports();
}

function appendMessage(role, text, sources = []) {
  const empty = chatMessages.querySelector(".empty-state");
  if (empty) empty.remove();

  const row = document.createElement("div");
  row.className = `msg ${role}`;

  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  avatar.textContent = role === "assistant" ? "👨‍⚕️" : "👤";

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = text;

  if (sources && sources.length) {
    const srcDiv = document.createElement("div");
    srcDiv.className = "sources";
    srcDiv.textContent =
      "Sources: " + sources.map((s) => `Page ${s.page}`).join(", ");
    bubble.appendChild(srcDiv);
  }

  row.appendChild(avatar);
  row.appendChild(bubble);
  chatMessages.appendChild(row);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

uploadBtn.addEventListener("click", (e) => {
  e.preventDefault();
  pdfInput.click();
});

pdfInput.addEventListener("change", async () => {
  const file = pdfInput.files[0];
  if (!file) return;

  uploadStatus.classList.remove("hidden");
  uploadStatus.textContent = `🧬 Uploading & indexing "${file.name}"...`;
  uploadBtn.disabled = true;

  try {
    const formData = new FormData();
    formData.append("file", file);

    const res = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Upload failed");
    }

    uploadStatus.textContent = `✅ Indexed ${data.total_chunks} chunks across ${data.total_pages} page(s) in ${data.indexing_seconds}s (${data.storage}).`;
    selectDocument(data.doc_id, data.filename);
  } catch (err) {
    uploadStatus.textContent = `⚠️ Error: ${err.message}`;
  } finally {
    uploadBtn.disabled = false;
    pdfInput.value = "";
  }
});

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const question = questionInput.value.trim();
  if (!question || !activeDocId) return;

  appendMessage("user", question);
  questionInput.value = "";
  questionInput.disabled = true;
  sendBtn.disabled = true;

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id: activeDocId, question }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Query failed");
    }
    appendMessage("assistant", data.answer, data.sources || []);
  } catch (err) {
    appendMessage("assistant", `⚠️ Clinical Error: ${err.message}`);
  } finally {
    questionInput.disabled = false;
    sendBtn.disabled = false;
    questionInput.focus();
  }
});

refreshHealth();
refreshReports();
setInterval(refreshHealth, 15000);
