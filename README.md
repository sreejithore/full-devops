# MedInsight AI — Clinical Report Intelligence Platform

MedInsight AI is a cloud-native, Retrieval-Augmented Generation (RAG) web application for analyzing medical PDF reports (lab results, discharge summaries, and clinical notes). It pairs a **Node.js** web UI and API gateway with a lightweight **Python FastAPI + ONNX Runtime** RAG microservice, persistent **AWS S3** storage with per-device session isolation, **Kubernetes (`k3s`)** orchestration, **Prometheus & Grafana** observability, **GitHub Actions** CI/CD, and **Terraform** Infrastructure as Code.

---

## Key Features

- **Clinical Document Intelligence UI (`frontend-node/`):**
  - Dark-themed clinical workstation with animated ECG hero stage, drag-and-drop PDF upload with scanline and multi-step ingestion progress, suggested clinical prompts, formatted insight cards, and clickable **Source Excerpt** drawers showing exact PDF page snippets.
- **Lightweight PyTorch-Free RAG Engine (`rag-service/`):**
  - Extracts text page-by-page with **PyMuPDF (`fitz`)** and splits into sentence-safe ~120-word chunks with 2-sentence overlap (`smart_chunk_text`).
  - Runs `sentence-transformers/multi-qa-MiniLM-L6-cos-v1` directly via **ONNX Runtime + `tokenizers`** (mean pooling + L2 normalization) without heavy PyTorch dependencies.
  - Indexes vectors in **FAISS (`IndexFlatIP`)**, removes near-duplicate retrieved chunks (`cosine similarity > 0.92`), and generates page-cited clinical answers via **Google Gemini (`gemini-3.5-flash-lite`)**.
- **Per-Device Isolation & Cloud Persistence (AWS S3):**
  - Assigns each browser/device an `HttpOnly; SameSite=Lax` session cookie (`medinsight_device_id`).
  - Each device only sees, views, downloads, queries, and deletes its own reports and conversations:
    - PDFs: `uploads/<device_id>/<doc_id>/<filename>`
    - Chat history: `chats/<device_id>/<doc_id>.json`
    - FAISS vector indexes: `indexes/<device_id>_<doc_id>/`
  - Includes a 2-click **Clear Chat** button per PDF (`DELETE /api/reports/:docId/chat`) that clears conversation history for that device while keeping the PDF and index intact.
  - Falls back automatically to in-memory storage when `S3_BUCKET` is unset for offline/local testing.
- **Full Observability & Optional Uptime Monitoring:**
  - Exposes Prometheus `/metrics` from both Node.js (`prom-client`) and FastAPI (`prometheus-fastapi-instrumentator` + custom RAG metrics).
  - Pre-provisioned **Grafana** datasource and **MedInsight AI Overview** dashboard.
  - Optional **Nagios** EC2 monitor (`enable_nagios = true` in Terraform).

---

## Architecture & Request Flow

```text
Developer git push (main)
   │
   ▼
GitHub Actions (.github/workflows/ci-cd.yml)
   ├─► Test: Node.js unit tests (node --test) + Python RAG tests (pytest)
   ├─► Build & Push: Docker images -> GitHub Container Registry (ghcr.io)
   └─► Deploy: SCP manifests & SSH rollout to AWS EC2 k3s cluster
           │
           ▼
AWS EC2 (Ubuntu + 2GB Swap + k3s + Traefik Ingress on Port 80)
   ├─► /        ──► medinsight-frontend-service (Node.js UI & Gateway :3000)
   │                   ├─► AWS S3 (per-device PDFs & chat history JSON)
   │                   └─► medinsight-rag-service (Python FastAPI :8000)
   │                          ├─► ONNX MiniLM + FAISS IndexFlatIP
   │                          ├─► AWS S3 (cached FAISS indexes)
   │                          └─► Google Gemini API (gemini-3.5-flash-lite)
   ├─► /grafana ──► grafana-service (:3000, pre-provisioned dashboard)
   └─► Private  ──► prometheus-service (:9090, scrapes /metrics every 15s)
```

---

## Tech Stack & Tools Used

| Layer | Technologies |
|---|---|
| **Frontend & API Gateway** | Node.js 22, Express, Multer, `@aws-sdk/client-s3`, `prom-client`, HTML5 / CSS3 / Vanilla JS |
| **AI & RAG Backend** | Python 3.12, FastAPI, Uvicorn, PyMuPDF (`fitz`), ONNX Runtime, `tokenizers`, `huggingface-hub`, `faiss-cpu`, NumPy, `google-genai` (`gemini-3.5-flash-lite`), Boto3, `prometheus-fastapi-instrumentator` |
| **Containerization** | Docker (`node:22-alpine`, `python:3.12-slim`), Docker Compose, GitHub Container Registry (`ghcr.io`) |
| **Orchestration** | Kubernetes (`k3s` on AWS EC2 / Minikube locally), Traefik Ingress, `PersistentVolumeClaim`, HorizontalPodAutoscaler (`HPA`) |
| **Monitoring** | Prometheus (`prom/prometheus:latest`), Grafana (`grafana/grafana:latest`), Optional Nagios (`jasonrivers/nagios:latest`) |
| **Cloud & IaC** | Terraform (`>= 1.5.0`), AWS EC2 (`t3.small` default / 2 GB swap), AWS S3, AWS IAM, AWS SSM Parameter Store, AWS VPC Security Groups |
| **CI/CD** | GitHub Actions |

---

## Project Structure

```text
.
├── .github/workflows/
│   └── ci-cd.yml                  # Test, build/push GHCR images, deploy to k3s
├── frontend-node/
│   ├── Dockerfile                 # node:22-alpine container
│   ├── package.json
│   ├── server.js                  # Express gateway, device cookies, S3, /metrics
│   ├── public/                    # Animated Clinical Workstation UI
│   └── tests/server.test.js       # Node.js built-in test runner suite
├── rag-service/
│   ├── Dockerfile                 # Slim Python 3.12 ONNX container (no PyTorch)
│   ├── requirements.txt
│   ├── main.py                    # FastAPI app (/health, /index, /query, /metrics)
│   ├── rag_engine.py              # ONNX MiniLM, chunking, FAISS, S3 cache, Gemini
│   └── tests/test_rag.py          # Pytest suite with mocked embedder & Gemini
├── k8s/
│   ├── configmap.yaml             # Non-secret config (local fallback)
│   ├── deployment.yaml            # Frontend & RAG Deployments + probes + limits
│   ├── hpa.yaml                   # CPU autoscaling (1–2 replicas)
│   ├── ingress.yaml               # Traefik routing (/ -> UI, /grafana -> Grafana)
│   ├── pvc.yaml                   # 2Gi cache for Hugging Face ONNX model files
│   └── service.yaml               # ClusterIP services
├── monitoring/
│   ├── prometheus-rbac.yaml       # ServiceAccount & ClusterRole for pod discovery
│   ├── prometheus-config.yaml     # Scrape jobs for frontend, rag, and K8s pods
│   ├── prometheus-deploy.yaml     # Prometheus Deployment & ClusterIP Service
│   ├── prometheus-local.yml       # Prometheus config for local Docker Compose
│   └── grafana-deploy.yaml        # Grafana + provisioned datasource & dashboard
├── terraform/
│   ├── main.tf                    # Terraform & provider versions (aws, tls, local)
│   ├── variables.tf               # Region, instance_type, key_name, enable_nagios
│   ├── keypair.tf                 # Generates RSA 4096 SSH keypair (.pem)
│   ├── s3.tf                      # Private AWS S3 bucket for PDFs, indexes & chats
│   ├── iam.tf                     # EC2 IAM role/profile for S3 & SSM Parameter Store
│   ├── ec2.tf                     # Ubuntu EC2 + 2GB swap + k3s + SSM secrets setup
│   ├── ec2_nagios.tf              # Optional Nagios EC2 (enable_nagios = true)
│   └── outputs.tf                 # Prints IP, URL formats, S3 bucket, SSH command
├── docker-compose.yml             # Local full-stack test environment
└── .env.example                   # Sample environment variables
```

---

## API Endpoints

### Node.js Gateway (`frontend-node/server.js`)
| Method & Path | Description |
|---|---|
| `GET /` | Serves the MedInsight AI web UI and sets `medinsight_device_id` cookie |
| `GET /api/health` | Returns gateway, S3, and downstream Python RAG health |
| `GET /api/reports` | Lists PDF reports uploaded by the current device |
| `POST /api/upload` | Uploads PDF to S3 (or memory) and indexes it in `rag-service` |
| `POST /api/chat` | Queries `rag-service` and appends Q&A + citations to device chat history |
| `GET /api/reports/:docId/chat` | Loads saved chat history for a device-owned PDF |
| `DELETE /api/reports/:docId/chat` | Clears chat history for a device-owned PDF (keeps PDF intact) |
| `GET /api/reports/:docId/pdf` | Views (`inline`) or downloads (`?download=1`) a device-owned PDF |
| `GET /metrics` | Prometheus metrics (`medinsight_node_*`) |

### Python RAG Service (`rag-service/main.py`)
| Method & Path | Description |
|---|---|
| `GET /health` | Reports model IDs, S3 configuration, and API key status |
| `POST /index` | Extracts PDF text, embeds chunks via ONNX, builds FAISS index |
| `POST /index-s3` | Fetches PDF from S3 and builds FAISS index |
| `POST /query` | Searches FAISS, filters redundant chunks, queries Gemini |
| `GET /metrics` | Prometheus metrics (`medinsight_rag_*` and FastAPI metrics) |

---

## Prerequisites

- **Local Development:** Docker Desktop, Node.js `>= 20`, Python `3.12`, Google Gemini API Key
- **Cloud Deployment:** AWS CLI v2, Terraform `>= 1.5.0`, GitHub Repository (with Actions & GHCR enabled)

---

## Running Locally (Docker Compose)

1. Copy `.env.example` to `.env` and add your Gemini API key:
   ```env
   GEMINI_API_KEY=your_google_gemini_api_key_here
   GEMINI_MODEL_NAME=gemini-3.5-flash-lite
   AWS_REGION=ap-south-1
   S3_BUCKET=
   ```
2. Start all services:
   ```bash
   docker compose up --build
   ```
3. Access locally:
   - **MedInsight AI App:** `http://localhost:3000`
   - **Prometheus:** `http://localhost:9090`
   - **Grafana:** `http://localhost:3001` (`admin` / `admin`)

### Running Unit Tests Locally
- **Node.js tests:**
  ```bash
  cd frontend-node
  npm install
  npm test
  ```
- **Python RAG tests:**
  ```bash
  cd rag-service
  pip install -r requirements.txt pytest httpx
  pytest -v
  ```

---

## Deploying to AWS with Terraform & GitHub Actions

### 1. Configure AWS Credentials & Store Secrets
1. Configure AWS CLI (`aws configure`) with IAM permissions for EC2, S3, IAM, SSM, and VPC.
2. Store your Gemini API key in AWS SSM Parameter Store:
   ```bash
   aws ssm put-parameter \
     --name "GEMINI_API_KEY" \
     --value "your_google_gemini_api_key_here" \
     --type "SecureString" \
     --region ap-south-1
   ```
   *(If you plan to enable Nagios later, also store `NAGIOS_USER` and `NAGIOS_PASS` in SSM.)*

### 2. Provision AWS Infrastructure (`k3s` + S3 + IAM)
```bash
cd terraform
terraform init
terraform apply
```
Terraform prompts for `grafana_admin_password` (or reads `TF_VAR_grafana_admin_password`), creates the S3 bucket, IAM instance profile, RSA SSH key (`.pem`), and EC2 instance (`t3.small` with 2 GB swap + `k3s`), and outputs your connection details.

### 3. Configure GitHub Actions Secrets & Variables
In your GitHub repository under **Settings → Secrets and variables → Actions**:
- **Secrets:**
  - `EC2_HOST` = `<EC2_PUBLIC_IP>`
  - `EC2_SSH_KEY` = contents of `terraform/medinsight-k3s-key.pem`
- **Variables:**
  - `ENABLE_AWS_DEPLOY` = `true`

Push to `main` to run tests, build/push Docker images to `ghcr.io/<github_owner>/...`, and deploy onto `k3s`. *(Set the two published GHCR packages to **Public** under your GitHub Packages settings if your repository is private/defaulting to private packages.)*

### 4. Access Format on AWS
Replace `<EC2_PUBLIC_IP>` with your instance's public IPv4 address:
- **Application UI:** `http://<EC2_PUBLIC_IP>`
- **Grafana Dashboard:** `http://<EC2_PUBLIC_IP>/grafana` *(Dashboards → MedInsight → MedInsight AI Overview)*
- **Prometheus UI (via SSH port-forward):**
  ```bash
  ssh -i terraform/medinsight-k3s-key.pem -L 9090:localhost:9090 ubuntu@<EC2_PUBLIC_IP> "kubectl port-forward svc/prometheus-service 9090:9090"
  ```
  Then open `http://localhost:9090`.
- **Optional Nagios Monitoring:**
  ```bash
  cd terraform
  terraform apply -var="enable_nagios=true"
  ```
  Access format: `http://<NAGIOS_PUBLIC_IP>` (disable afterward with `terraform apply -var="enable_nagios=false"`).

---

## Cost & Cleanup Notes

- **Pause compute when idle:** Stop the EC2 instance from the AWS Console (if its public IP changes on restart, update `EC2_HOST` in GitHub Secrets).
- **Full teardown:** Run `terraform destroy` inside `terraform/` to remove all AWS resources cleanly.
