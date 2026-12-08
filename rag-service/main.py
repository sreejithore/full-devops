"""FastAPI entrypoint for the MedInsight Python RAG microservice."""

from __future__ import annotations

import os
import time
import uuid

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from prometheus_client import Counter, Histogram
from prometheus_fastapi_instrumentator import Instrumentator
from pydantic import BaseModel, Field

from rag_engine import EMBED_MODEL_ID, GEMINI_MODEL_NAME, MedInsightRAGEngine

app = FastAPI(title="MedInsight RAG Microservice", version="2.0.0")
engine = MedInsightRAGEngine()

# Custom domain metrics for Prometheus & Grafana
RAG_CHUNKS_INDEXED = Counter(
    "medinsight_rag_chunks_indexed_total",
    "Total PDF chunks indexed into FAISS",
)
RAG_EMBED_DURATION = Histogram(
    "medinsight_rag_index_duration_seconds",
    "Duration of PDF parsing, chunking, and embedding",
)
RAG_QUERY_DURATION = Histogram(
    "medinsight_rag_query_duration_seconds",
    "Duration of FAISS search and Gemini generation",
)
RAG_GEMINI_ERRORS = Counter(
    "medinsight_rag_gemini_errors_total",
    "Total errors calling Gemini API",
)

Instrumentator().instrument(app).expose(app, endpoint="/metrics", include_in_schema=False)


class QueryRequest(BaseModel):
    doc_id: str = Field(..., min_length=1)
    question: str = Field(..., min_length=1, max_length=2000)


class S3IndexRequest(BaseModel):
    doc_id: str = Field(..., min_length=1)
    filename: str = Field(..., min_length=1)
    s3_key: str = Field(..., min_length=1)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "embed_model": EMBED_MODEL_ID,
        "gemini_model": GEMINI_MODEL_NAME,
        "s3_enabled": bool(engine.s3_bucket),
        "gemini_key_configured": bool(os.getenv("GEMINI_API_KEY", "").strip()),
    }


@app.post("/index")
async def index_pdf(
    file: UploadFile = File(...),
    doc_id: str | None = Form(default=None),
) -> dict[str, object]:
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    pdf_bytes = await file.read()
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Uploaded PDF is empty.")

    resolved_id = doc_id or str(uuid.uuid4())
    start = time.perf_counter()
    try:
        result = engine.index_pdf_bytes(resolved_id, file.filename, pdf_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Indexing failed: {exc}") from exc

    RAG_EMBED_DURATION.observe(time.perf_counter() - start)
    RAG_CHUNKS_INDEXED.inc(result["total_chunks"])
    return result


@app.post("/index-s3")
def index_pdf_from_s3(payload: S3IndexRequest) -> dict[str, object]:
    start = time.perf_counter()
    try:
        pdf_bytes = engine.fetch_pdf_from_s3(payload.s3_key)
        result = engine.index_pdf_bytes(payload.doc_id, payload.filename, pdf_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"S3 indexing failed: {exc}") from exc

    RAG_EMBED_DURATION.observe(time.perf_counter() - start)
    RAG_CHUNKS_INDEXED.inc(result["total_chunks"])
    return result


@app.post("/query")
def query_pdf(payload: QueryRequest) -> dict[str, object]:
    start = time.perf_counter()
    try:
        result = engine.query(payload.doc_id, payload.question)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        RAG_GEMINI_ERRORS.inc()
        raise HTTPException(status_code=502, detail=f"RAG query failed: {exc}") from exc
    finally:
        RAG_QUERY_DURATION.observe(time.perf_counter() - start)

    return result


@app.delete("/documents/{doc_id}")
def delete_document(doc_id: str) -> dict[str, object]:
    if not doc_id or "/" in doc_id or ".." in doc_id:
        raise HTTPException(status_code=400, detail="Invalid document ID.")
    try:
        was_cached = engine.delete_document(doc_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to delete document index: {exc}") from exc
    return {"deleted": True, "doc_id": doc_id, "was_cached": was_cached}
