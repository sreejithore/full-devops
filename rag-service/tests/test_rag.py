"""Unit tests for MedInsight RAG service (mocked embedder & Gemini for CI)."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import fitz
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as rag_main
from rag_engine import MedInsightRAGEngine, smart_chunk_text


class FakeEmbedder:
    def encode(self, texts, normalize_embeddings=True, batch_size=32):
        vecs = []
        for t in texts:
            v = np.array([len(t) % 13 + 1.0, sum(ord(c) for c in t[:5]) % 17 + 1.0, 1.0], dtype="float32")
            if normalize_embeddings:
                v = v / np.linalg.norm(v)
            vecs.append(v)
        return np.array(vecs, dtype="float32")


class FakeGeminiModels:
    def generate_content(self, model, contents, config):
        return SimpleNamespace(text="Hemoglobin is 13.8 g/dL [Page 1].")


class FakeGeminiClient:
    def __init__(self):
        self.models = FakeGeminiModels()


def _make_sample_pdf_bytes() -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text(
        (72, 72),
        "Patient Report: Hemoglobin is 13.8 g/dL which is within normal range. "
        "White blood cell count is 6.4 x10^9/L. Platelet count is normal.",
    )
    data = doc.tobytes()
    doc.close()
    return data


def test_smart_chunk_text_preserves_sentences():
    text = " ".join([f"Sentence number {i} contains clinical data." for i in range(40)])
    chunks = smart_chunk_text(text, chunk_size=30)
    assert len(chunks) >= 2
    assert all(len(c) > 20 for c in chunks)


def test_health_index_query_and_metrics():
    rag_main.engine = MedInsightRAGEngine(
        embed_model=FakeEmbedder(),
        gemini_client=FakeGeminiClient(),
    )
    client = TestClient(rag_main.app)

    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json()["status"] == "ok"

    pdf_bytes = _make_sample_pdf_bytes()
    idx_res = client.post(
        "/index",
        files={"file": ("lab_report.pdf", pdf_bytes, "application/pdf")},
        data={"doc_id": "test-doc-1"},
    )
    assert idx_res.status_code == 200
    body = idx_res.json()
    assert body["doc_id"] == "test-doc-1"
    assert body["total_pages"] == 1
    assert body["total_chunks"] >= 1

    q_res = client.post(
        "/query",
        json={"doc_id": "test-doc-1", "question": "What is the hemoglobin level?"},
    )
    assert q_res.status_code == 200
    assert "13.8" in q_res.json()["answer"]
    assert len(q_res.json()["sources"]) >= 1

    metrics_res = client.get("/metrics")
    assert metrics_res.status_code == 200
    assert "medinsight_rag_chunks_indexed_total" in metrics_res.text

    del_res = client.delete("/documents/test-doc-1")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True
    assert del_res.json()["was_cached"] is True

    q_after_del = client.post(
        "/query",
        json={"doc_id": "test-doc-1", "question": "What is the hemoglobin level?"},
    )
    assert q_after_del.status_code == 404

    del_again = client.delete("/documents/test-doc-1")
    assert del_again.status_code == 200
    assert del_again.json()["was_cached"] is False


def test_delete_document_cleans_s3_index(monkeypatch):
    monkeypatch.setenv("S3_BUCKET", "test-bucket")
    deleted_keys = []

    class FakeS3:
        def delete_object(self, Bucket, Key):
            deleted_keys.append((Bucket, Key))

    eng = MedInsightRAGEngine(
        embed_model=FakeEmbedder(),
        gemini_client=FakeGeminiClient(),
        s3_client=FakeS3(),
    )
    eng.delete_document("dev1_doc1")
    assert deleted_keys == [
        ("test-bucket", "indexes/dev1_doc1/index.faiss"),
        ("test-bucket", "indexes/dev1_doc1/embeddings.npy"),
        ("test-bucket", "indexes/dev1_doc1/metadata.json"),
    ]
