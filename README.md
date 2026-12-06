# MedInsight AI — Node.js + Python RAG + Kubernetes (k3s) + AWS + Prometheus/Grafana

AI-powered Medical Report Assistant built with a **Node.js UI & API Gateway**, **Python FastAPI RAG Microservice** (PyMuPDF + `multi-qa-MiniLM-L6-cos-v1` + FAISS + Google Gemini `2.5-flash`), **AWS S3** cloud storage, **Kubernetes (`k3s` on AWS Free Tier EC2)**, **GitHub Actions CI/CD**, **Prometheus + Grafana** observability, and optional **Nagios** uptime monitoring.

## Architecture

- **`frontend-node/`**: Node.js (Express + vanilla SPA) dark-themed MedInsight UI, PDF upload via `multer`, AWS S3 storage (`@aws-sdk/client-s3`), and Prometheus `/metrics` (`prom-client`).
- **`rag-service/`**: Python FastAPI service with PyMuPDF chunking, ONNX `multi-qa-MiniLM-L6-cos-v1` embeddings (zero PyTorch bloat), FAISS `IndexFlatIP`, cosine deduplication, Gemini `3.5-flash-lite` Q&A, S3 index caching (`boto3`), and `/metrics`.
- **`k8s/`**: Kubernetes manifests (`Deployment`, `Service`, `PVC`, `HPA`, `Ingress`, `ConfigMap`) compatible with AWS `k3s` (Traefik) and local Minikube.
- **`monitoring/`**: Lightweight Prometheus + Grafana manifests with a pre-provisioned MedInsight dashboard.
- **`terraform/`**: Provisions AWS Free Tier EC2 (`k3s` + 2 GB swap), private S3 bucket, IAM Role/Instance Profile, SSM secret injection, and optional Nagios EC2 (`enable_nagios = true`).
- **`.github/workflows/ci-cd.yml`**: Automated test $\rightarrow$ Docker build & push to GHCR $\rightarrow$ `k3s` rollout on AWS EC2.

## Quick Start (Local Docker Compose)

1. Copy `.env.example` to `.env` and set `GEMINI_API_KEY`.
2. Run:
   ```bash
   docker compose up --build
   ```
3. Open:
   - **MedInsight App:** http://localhost:3000
   - **Prometheus:** http://localhost:9090
   - **Grafana:** http://localhost:3001 (`admin` / `admin`)

## Cloud Deployment (AWS Free Tier + GitHub Actions)

1. Store `GEMINI_API_KEY` in AWS SSM Parameter Store (`ap-south-1`).
2. Run `terraform init` and `terraform apply` inside `terraform/`.
3. Add GitHub Repository Secrets (`EC2_HOST`, `EC2_SSH_KEY`) and Variable (`ENABLE_AWS_DEPLOY=true`), then push to `main`.
4. Access your live app at `http://<k3s_public_ip>` and Grafana at `http://<k3s_public_ip>/grafana`.
