"""Lightweight ONNX + FAISS + Gemini RAG engine for MedInsight AI."""

from __future__ import annotations

import json
import os
import re
import tempfile
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import boto3
import faiss
import fitz  # PyMuPDF
import numpy as np
import onnxruntime as ort
from dotenv import load_dotenv
from google import genai
from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer

load_dotenv()

EMBED_MODEL_ID = os.getenv("EMBED_MODEL_NAME", "sentence-transformers/multi-qa-MiniLM-L6-cos-v1")
GEMINI_MODEL_NAME = os.getenv("GEMINI_MODEL_NAME", "gemini-3.5-flash-lite")
MAX_CACHED_DOCS = int(os.getenv("MAX_CACHED_DOCS", "5"))


class OnnxMiniLMEmbedder:
    """Runs multi-qa-MiniLM-L6-cos-v1 via ONNX Runtime without PyTorch."""

    def __init__(self, model_id: str = EMBED_MODEL_ID, max_length: int = 512) -> None:
        self.model_id = model_id
        tokenizer_path = hf_hub_download(repo_id=model_id, filename="tokenizer.json")
        onnx_path = hf_hub_download(repo_id=model_id, filename="onnx/model.onnx")

        self.tokenizer = Tokenizer.from_file(tokenizer_path)
        self.tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
        self.tokenizer.enable_truncation(max_length=max_length)

        sess_options = ort.SessionOptions()
        sess_options.intra_op_num_threads = 2
        self.session = ort.InferenceSession(
            onnx_path, sess_options=sess_options, providers=["CPUExecutionProvider"]
        )
        self.input_names = {inp.name for inp in self.session.get_inputs()}

    def encode(
        self,
        texts: list[str],
        normalize_embeddings: bool = True,
        batch_size: int = 32,
    ) -> np.ndarray:
        if not texts:
            return np.empty((0, 384), dtype=np.float32)

        all_vecs: list[np.ndarray] = []
        for start in range(0, len(texts), batch_size):
            batch = texts[start : start + batch_size]
            encodings = self.tokenizer.encode_batch(batch)

            input_ids = np.array([enc.ids for enc in encodings], dtype=np.int64)
            attention_mask = np.array([enc.attention_mask for enc in encodings], dtype=np.int64)
            ort_inputs: dict[str, np.ndarray] = {
                "input_ids": input_ids,
                "attention_mask": attention_mask,
            }
            if "token_type_ids" in self.input_names:
                ort_inputs["token_type_ids"] = np.array(
                    [enc.type_ids for enc in encodings], dtype=np.int64
                )

            token_embeddings = self.session.run(None, ort_inputs)[0]
            mask = attention_mask[:, :, None].astype(np.float32)
            pooled = (token_embeddings * mask).sum(axis=1) / np.clip(
                mask.sum(axis=1), 1e-9, None
            )

            if normalize_embeddings:
                norms = np.linalg.norm(pooled, axis=1, keepdims=True)
                pooled = pooled / np.clip(norms, 1e-12, None)

            all_vecs.append(pooled.astype(np.float32))

        return np.vstack(all_vecs)


@dataclass
class IndexedDocument:
    """In-memory representation of an indexed PDF document."""

    doc_id: str
    filename: str
    total_pages: int
    chunks: list[dict[str, Any]]
    embeddings: np.ndarray
    index: faiss.IndexFlatIP


def smart_chunk_text(text: str, chunk_size: int = 120) -> list[str]:
    """Split text into sentence-safe ~120-word chunks with a 2-sentence overlap."""
    parts = re.split(r"(?<=[.!?])\s+", text.strip())
    chunks: list[str] = []
    current_chunk: list[str] = []
    current_count = 0

    for part in parts:
        cleaned = part.strip()
        if not cleaned:
            continue
        word_count = len(cleaned.split())
        current_chunk.append(cleaned)
        current_count += word_count

        if current_count >= chunk_size:
            chunks.append(" ".join(current_chunk).strip())
            current_chunk = current_chunk[-2:] if len(current_chunk) > 2 else []
            current_count = sum(len(s.split()) for s in current_chunk)

    if current_chunk:
        chunks.append(" ".join(current_chunk).strip())

    return [c for c in chunks if len(c) > 20]


def filter_redundant_chunks(
    results: list[dict[str, Any]],
    embeddings: np.ndarray,
    similarity_threshold: float = 0.92,
) -> list[dict[str, Any]]:
    """Remove near-duplicate retrieved chunks using cosine similarity on L2-normalized vectors."""
    if not results:
        return []
    idxs = [r["index"] for r in results]
    selected_embeds = embeddings[idxs]
    keep: list[int] = []

    for i, emb in enumerate(selected_embeds):
        is_redundant = False
        for j in keep:
            # Vectors are L2-normalized, so dot product equals cosine similarity
            sim = float(np.dot(emb, selected_embeds[j]))
            if sim > similarity_threshold:
                is_redundant = True
                break
        if not is_redundant:
            keep.append(i)

    return [results[i] for i in keep]


class MedInsightRAGEngine:
    """Manages PDF indexing, optional S3 index caching, FAISS retrieval, and Gemini Q&A."""

    def __init__(
        self,
        embed_model: Any | None = None,
        gemini_client: Any | None = None,
        s3_client: Any | None = None,
    ) -> None:
        self._embed_model = embed_model
        self._gemini_client = gemini_client
        self._s3_client = s3_client
        self.s3_bucket = os.getenv("S3_BUCKET", "").strip()
        self.aws_region = os.getenv("AWS_REGION", "ap-south-1").strip()
        self._cache: OrderedDict[str, IndexedDocument] = OrderedDict()

    @property
    def embed_model(self) -> Any:
        if self._embed_model is None:
            self._embed_model = OnnxMiniLMEmbedder(EMBED_MODEL_ID)
        return self._embed_model

    @property
    def gemini_client(self) -> Any:
        if self._gemini_client is None:
            api_key = os.getenv("GEMINI_API_KEY", "").strip()
            if not api_key:
                raise RuntimeError("GEMINI_API_KEY is not configured.")
            self._gemini_client = genai.Client(api_key=api_key)
        return self._gemini_client

    @property
    def s3_client(self) -> Any:
        if self._s3_client is None and self.s3_bucket:
            self._s3_client = boto3.client("s3", region_name=self.aws_region)
        return self._s3_client

    def _put_cache(self, doc: IndexedDocument) -> None:
        self._cache[doc.doc_id] = doc
        self._cache.move_to_end(doc.doc_id)
        while len(self._cache) > MAX_CACHED_DOCS:
            self._cache.popitem(last=False)

    def _save_index_to_s3(self, doc: IndexedDocument) -> None:
        if not self.s3_bucket or self.s3_client is None:
            return
        with tempfile.TemporaryDirectory() as tmpdir:
            index_path = Path(tmpdir) / "index.faiss"
            emb_path = Path(tmpdir) / "embeddings.npy"
            meta_path = Path(tmpdir) / "metadata.json"

            faiss.write_index(doc.index, str(index_path))
            np.save(str(emb_path), doc.embeddings)
            meta_path.write_text(
                json.dumps(
                    {
                        "doc_id": doc.doc_id,
                        "filename": doc.filename,
                        "total_pages": doc.total_pages,
                        "chunks": doc.chunks,
                    }
                ),
                encoding="utf-8",
            )

            prefix = f"indexes/{doc.doc_id}"
            self.s3_client.upload_file(str(index_path), self.s3_bucket, f"{prefix}/index.faiss")
            self.s3_client.upload_file(str(emb_path), self.s3_bucket, f"{prefix}/embeddings.npy")
            self.s3_client.upload_file(str(meta_path), self.s3_bucket, f"{prefix}/metadata.json")

    def _load_index_from_s3(self, doc_id: str) -> IndexedDocument | None:
        if not self.s3_bucket or self.s3_client is None:
            return None
        prefix = f"indexes/{doc_id}"
        with tempfile.TemporaryDirectory() as tmpdir:
            index_path = Path(tmpdir) / "index.faiss"
            emb_path = Path(tmpdir) / "embeddings.npy"
            meta_path = Path(tmpdir) / "metadata.json"
            try:
                self.s3_client.download_file(self.s3_bucket, f"{prefix}/index.faiss", str(index_path))
                self.s3_client.download_file(self.s3_bucket, f"{prefix}/embeddings.npy", str(emb_path))
                self.s3_client.download_file(self.s3_bucket, f"{prefix}/metadata.json", str(meta_path))
            except Exception:
                return None

            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            index = faiss.read_index(str(index_path))
            embeddings = np.load(str(emb_path)).astype("float32")
            doc = IndexedDocument(
                doc_id=meta["doc_id"],
                filename=meta["filename"],
                total_pages=meta["total_pages"],
                chunks=meta["chunks"],
                embeddings=embeddings,
                index=index,
            )
            self._put_cache(doc)
            return doc

    def fetch_pdf_from_s3(self, s3_key: str) -> bytes:
        if not self.s3_bucket or self.s3_client is None:
            raise RuntimeError("S3_BUCKET is not configured.")
        response = self.s3_client.get_object(Bucket=self.s3_bucket, Key=s3_key)
        return response["Body"].read()

    def index_pdf_bytes(self, doc_id: str, filename: str, pdf_bytes: bytes) -> dict[str, Any]:
        """Extract text from PDF bytes, create FAISS index, and cache in memory (+ S3)."""
        start = time.perf_counter()
        with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
            tmp.write(pdf_bytes)
            tmp_path = tmp.name

        try:
            doc = fitz.open(tmp_path)
            total_pages = doc.page_count
            chunk_metadata: list[dict[str, Any]] = []
            for page_num in range(total_pages):
                page = doc.load_page(page_num)
                text = page.get_text("text")
                for chunk in smart_chunk_text(text):
                    chunk_metadata.append({"text": chunk, "page": page_num + 1})
            doc.close()
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

        if not chunk_metadata:
            raise ValueError("No readable text found in the uploaded PDF.")

        texts = [c["text"] for c in chunk_metadata]
        embeddings = self.embed_model.encode(texts, normalize_embeddings=True).astype("float32")

        dim = embeddings.shape[1]
        index = faiss.IndexFlatIP(dim)
        index.add(embeddings)

        indexed_doc = IndexedDocument(
            doc_id=doc_id,
            filename=filename,
            total_pages=total_pages,
            chunks=chunk_metadata,
            embeddings=embeddings,
            index=index,
        )
        self._put_cache(indexed_doc)
        self._save_index_to_s3(indexed_doc)

        elapsed = round(time.perf_counter() - start, 3)
        return {
            "doc_id": doc_id,
            "filename": filename,
            "total_pages": total_pages,
            "total_chunks": len(chunk_metadata),
            "indexing_seconds": elapsed,
            "s3_persisted": bool(self.s3_bucket),
        }

    def get_document(self, doc_id: str) -> IndexedDocument | None:
        if doc_id in self._cache:
            self._cache.move_to_end(doc_id)
            return self._cache[doc_id]
        return self._load_index_from_s3(doc_id)

    def delete_document(self, doc_id: str) -> bool:
        """Remove an indexed document from the in-memory cache and S3 if configured."""
        existed = self._cache.pop(doc_id, None) is not None
        if self.s3_bucket and self.s3_client is not None:
            prefix = f"indexes/{doc_id}"
            for suffix in ("index.faiss", "embeddings.npy", "metadata.json"):
                self.s3_client.delete_object(Bucket=self.s3_bucket, Key=f"{prefix}/{suffix}")
        return existed

    def query(self, doc_id: str, question: str, top_k: int = 6) -> dict[str, Any]:
        """Search FAISS for relevant chunks and synthesize an answer with Gemini."""
        doc = self.get_document(doc_id)
        if doc is None:
            raise KeyError(f"Document '{doc_id}' not found. Please upload and index it first.")

        q_vec = self.embed_model.encode([question], normalize_embeddings=True).astype("float32")
        _, indices = doc.index.search(q_vec, min(top_k, len(doc.chunks)))

        raw_results = [
            {**doc.chunks[i], "index": int(i)} for i in indices[0] if i != -1
        ]
        results = filter_redundant_chunks(raw_results, doc.embeddings)

        if not results:
            return {"answer": "No relevant information found in this report.", "sources": []}

        ordered = sorted(results, key=lambda x: x["page"])
        meta_context = "\n\n".join(
            [f"[Source Page {r['page']}] {r['text']}" for r in ordered]
        )

        prompt = (
            "You are a clinical report assistant. Answer the question based ONLY on the context.\n"
            "Cite source page numbers like [Page X] when referencing findings. "
            "If the context does not contain the answer, state that clearly.\n\n"
            f"Context:\n{meta_context}\n\n"
            f"Question: {question}"
        )

        response = self.gemini_client.models.generate_content(
            model=GEMINI_MODEL_NAME,
            contents=prompt,
            config={
                "max_output_tokens": 800,
                "temperature": 0.2,
            },
        )
        answer_text = (response.text or "").strip() or "No answer generated."
        sources = [
            {"page": r["page"], "snippet": r["text"][:240]} for r in ordered
        ]
        return {"answer": answer_text, "sources": sources}
