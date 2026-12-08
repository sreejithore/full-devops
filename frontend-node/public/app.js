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
const viewPdfLink = document.getElementById("viewPdfLink");
const downloadPdfLink = document.getElementById("downloadPdfLink");
const clearChatBtn = document.getElementById("clearChatBtn");
const themeButtons = document.querySelectorAll(".theme-btn");

function applyTheme(theme) {
  const resolved = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", resolved);
  localStorage.setItem("medinsight_theme", resolved);
  themeButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === resolved);
  });
}

themeButtons.forEach((btn) => {
  btn.addEventListener("click", () => applyTheme(btn.dataset.theme));
});

applyTheme(localStorage.getItem("medinsight_theme") || "dark");

let activeDocId = null;
let activeFilename = "";
let clearConfirmTimer = null;
let pendingDeleteDocId = null;
let deleteConfirmTimer = null;
const reportMetadataMap = new Map();

const TRASH_ICON_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <polyline points="3 6 5 6 21 6"/>
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
    <path d="M10 11v6"/>
    <path d="M14 11v6"/>
    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
  </svg>
`;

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

async function refreshReports(autoRestore = false) {
  try {
    const res = await fetch("/api/reports");
    const { reports = [] } = await res.json();
    resetDeleteConfirmState();

    if (!reports.length) {
      reportsList.innerHTML = '<li class="empty-list">No reports uploaded yet.</li>';
      if (activeDocId) {
        clearActiveDocumentState();
      }
      return;
    }

    if (activeDocId && !reports.some((r) => r.doc_id === activeDocId)) {
      clearActiveDocumentState();
    }

    reportsList.innerHTML = "";
    reports.forEach((r) => {
      if (!reportMetadataMap.has(r.doc_id) || r.total_pages) {
        reportMetadataMap.set(r.doc_id, { ...reportMetadataMap.get(r.doc_id), ...r });
      }
      const li = document.createElement("li");
      li.className = `report-item ${r.doc_id === activeDocId ? "active" : ""}`;

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "report-select-btn";
      selectBtn.innerHTML = `
        <span class="report-name" title="${escapeHtml(r.filename)}">📄 ${escapeHtml(r.filename)}</span>
      `;
      selectBtn.onclick = () => selectDocument(r.doc_id, r.filename);

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "report-delete-btn";
      deleteBtn.title = "Delete report";
      deleteBtn.setAttribute("aria-label", `Delete ${r.filename}`);
      deleteBtn.innerHTML = TRASH_ICON_SVG;
      deleteBtn.onclick = (e) => {
        e.stopPropagation();
        handleDeleteReport(r.doc_id, r.filename, deleteBtn, selectBtn);
      };

      li.appendChild(selectBtn);
      li.appendChild(deleteBtn);
      reportsList.appendChild(li);
    });

    if (autoRestore && !activeDocId) {
      const savedId = localStorage.getItem("medinsight_active_doc_id");
      const match = reports.find((r) => r.doc_id === savedId);
      if (match) {
        await selectDocument(match.doc_id, match.filename);
      }
    }
  } catch {
    // Ignore transient list errors
  }
}

async function selectDocument(docId, filename) {
  activeDocId = docId;
  activeFilename = filename;
  resetClearChatState();
  localStorage.setItem("medinsight_active_doc_id", docId);

  dropzoneTitle.textContent = filename;
  dropzoneTitle.title = filename;
  questionInput.disabled = false;
  questionInput.placeholder = `Ask clinical questions about ${filename}...`;
  sendBtn.disabled = false;
  quickPrompts.classList.remove("hidden");

  const encodedId = encodeURIComponent(docId);
  viewPdfLink.href = `/api/reports/${encodedId}/pdf`;
  downloadPdfLink.href = `/api/reports/${encodedId}/pdf?download=1`;

  // Update active doc bar without storage/infra badges
  const meta = reportMetadataMap.get(docId) || {};
  activeDocName.textContent = filename;
  const chips = [];
  if (meta.total_pages) chips.push(`${meta.total_pages} page(s)`);
  if (meta.total_chunks) chips.push(`${meta.total_chunks} sections`);
  activeDocMetrics.innerHTML = chips.map((c) => `<span class="metric-chip">${escapeHtml(c)}</span>`).join("");
  activeDocBar.classList.remove("hidden");

  // Load saved conversation history from backend (S3 / local)
  chatMessages.innerHTML = "";
  let loadedMessages = [];
  try {
    const res = await fetch(`/api/reports/${encodedId}/chat`);
    if (res.ok) {
      const data = await res.json();
      loadedMessages = data.messages || [];
    }
  } catch {
    loadedMessages = [];
  }

  if (loadedMessages.length > 0) {
    loadedMessages.forEach((msg) => {
      if (msg.role === "user") {
        appendUserQuery(msg.content);
      } else {
        appendInsightCard(msg.content, msg.sources || [], false);
      }
    });
  } else {
    appendInsightCard(
      `Report **${filename}** is ready for clinical analysis. Use the suggested queries below or ask your own question.`,
      [],
      false
    );
  }

  refreshReports(false);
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
      <span>Analyzing clinical report...</span>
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
    uploadStatus.textContent = `Report ready (${data.total_pages} page(s)).`;
    uploadStatus.classList.remove("hidden");

    await selectDocument(data.doc_id, data.filename);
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

function resetDeleteConfirmState() {
  if (deleteConfirmTimer) {
    clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
  }
  pendingDeleteDocId = null;
  reportsList.querySelectorAll(".report-delete-btn.confirming").forEach((btn) => {
    btn.classList.remove("confirming");
    btn.innerHTML = TRASH_ICON_SVG;
    btn.title = "Delete report";
    btn.disabled = false;
  });
}

function clearActiveDocumentState() {
  activeDocId = null;
  activeFilename = "";
  resetClearChatState();
  localStorage.removeItem("medinsight_active_doc_id");

  dropzoneTitle.textContent = "Drop Medical PDF Here";
  dropzoneTitle.removeAttribute("title");
  questionInput.value = "";
  questionInput.disabled = true;
  questionInput.placeholder = "Upload or select a medical report to ask clinical questions...";
  sendBtn.disabled = true;
  quickPrompts.classList.add("hidden");

  activeDocBar.classList.add("hidden");
  activeDocName.textContent = "-";
  activeDocMetrics.innerHTML = "";
  viewPdfLink.href = "#";
  downloadPdfLink.href = "#";
  pipelineProgress.classList.add("hidden");

  chatMessages.innerHTML = "";
  if (welcomeStage) {
    chatMessages.appendChild(welcomeStage);
  }
}

async function handleDeleteReport(docId, filename, deleteBtn, selectBtn) {
  if (pendingDeleteDocId !== docId) {
    resetDeleteConfirmState();
    pendingDeleteDocId = docId;
    deleteBtn.classList.add("confirming");
    deleteBtn.textContent = "Delete?";
    deleteBtn.title = "Click again to confirm deletion";
    deleteConfirmTimer = setTimeout(resetDeleteConfirmState, 4000);
    return;
  }

  clearTimeout(deleteConfirmTimer);
  deleteConfirmTimer = null;
  pendingDeleteDocId = null;
  deleteBtn.disabled = true;
  if (selectBtn) selectBtn.disabled = true;
  deleteBtn.textContent = "...";

  try {
    const res = await fetch(`/api/reports/${encodeURIComponent(docId)}`, {
      method: "DELETE",
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to delete report.");
    }

    reportMetadataMap.delete(docId);
    if (docId === activeDocId) {
      clearActiveDocumentState();
    }

    uploadStatus.className = "upload-banner";
    uploadStatus.textContent = `Deleted ${filename}.`;
    uploadStatus.classList.remove("hidden");

    await refreshReports(false);
  } catch (err) {
    uploadStatus.className = "upload-banner error";
    uploadStatus.textContent = `Delete failed: ${err.message}`;
    uploadStatus.classList.remove("hidden");
    deleteBtn.classList.remove("confirming");
    deleteBtn.innerHTML = TRASH_ICON_SVG;
    deleteBtn.title = "Delete report";
    deleteBtn.disabled = false;
    if (selectBtn) selectBtn.disabled = false;
  }
}

function resetClearChatState() {
  if (clearConfirmTimer) {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
  clearChatBtn.classList.remove("confirming");
  clearChatBtn.textContent = "Clear Chat";
  clearChatBtn.disabled = false;
}

clearChatBtn.addEventListener("click", async () => {
  if (!activeDocId) return;

  if (!clearChatBtn.classList.contains("confirming")) {
    clearChatBtn.classList.add("confirming");
    clearChatBtn.textContent = "Confirm Clear?";
    clearConfirmTimer = setTimeout(resetClearChatState, 4000);
    return;
  }

  clearTimeout(clearConfirmTimer);
  clearConfirmTimer = null;
  clearChatBtn.disabled = true;
  clearChatBtn.textContent = "Clearing...";

  try {
    const res = await fetch(`/api/reports/${encodeURIComponent(activeDocId)}/chat`, {
      method: "DELETE",
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to clear chat history.");
    }

    chatMessages.innerHTML = "";
    appendInsightCard(
      `Chat history cleared for **${activeFilename}**. The report is still loaded — ask a new question anytime.`,
      [],
      false
    );
  } catch (err) {
    appendInsightCard(err.message, [], true);
  } finally {
    resetClearChatState();
  }
});

// Event Listeners
heroUploadBtn.addEventListener("click", () => pdfInput.click());
refreshReportsBtn.addEventListener("click", () => refreshReports(false));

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

refreshReports(true);
