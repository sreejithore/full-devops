<div align="center">

# 🧬 MedInsight AI

### Clinical Report Intelligence Platform · Node.js + ONNX RAG + Kubernetes + AWS

[![Node.js](https://img.shields.io/badge/Node.js-22_LTS-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.12-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Docker](https://img.shields.io/badge/Docker-Containers-2496ED?style=for-the-badge&logo=docker&logoColor=white)](https://www.docker.com/)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-k3s-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)](https://k3s.io/)
[![Prometheus](https://img.shields.io/badge/Prometheus-Monitoring-E6522C?style=for-the-badge&logo=prometheus&logoColor=white)](https://prometheus.io/)
[![Grafana](https://img.shields.io/badge/Grafana-Dashboards-F46800?style=for-the-badge&logo=grafana&logoColor=white)](https://grafana.com/)
[![Terraform](https://img.shields.io/badge/Terraform-IaC-7B42BC?style=for-the-badge&logo=terraform&logoColor=white)](https://www.terraform.io/)
[![AWS](https://img.shields.io/badge/AWS-EC2_%7C_S3_%7C_SSM-FF9900?style=for-the-badge&logo=amazonaws&logoColor=white)](https://aws.amazon.com/)
[![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-CI%2FCD-2088FF?style=for-the-badge&logo=githubactions&logoColor=white)](https://github.com/features/actions)

<p>
  An end-to-end, production-style medical PDF analysis platform combining a <strong>clinical dark-mode Node.js workstation</strong>, a <strong>PyTorch-free ONNX + FAISS RAG microservice</strong> powered by <strong>Google Gemini</strong>, <strong>per-device isolated AWS S3 storage</strong>, and full <strong>Kubernetes + Prometheus + Grafana + CI/CD</strong> automation.
</p>

[Features](#-key-features) • [Architecture](#-system-architecture) • [How It Works](#-how-the-rag-pipeline-works) • [Quick Start](#-local-development-docker-compose) • [AWS Deployment](#-cloud-deployment-aws--terraform--cicd) • [API Reference](#-api-reference)

</div>

---

## ✨ Key Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🩺 Clinical Intelligence UI</h3>
      <ul>
        <li>Animated SVG ECG hero stage &amp; drag-and-drop PDF ingestion with live 3-step pipeline feedback</li>
        <li>Structured clinical insight cards with markdown formatting &amp; one-click copy</li>
        <li>Clickable <strong>Source Excerpt</strong> chips revealing exact cited PDF page snippets</li>
        <li>Inline <strong>View PDF</strong>, <strong>Download</strong>, and 2-step <strong>Clear Chat</strong> actions</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>⚡ Lightweight ONNX RAG Engine</h3>
      <ul>
        <li>Sentence-safe 120-word chunking (2-sentence overlap) via <strong>PyMuPDF</strong></li>
        <li>Runs <code>multi-qa-MiniLM-L6-cos-v1</code> directly on <strong>ONNX Runtime</strong> (zero PyTorch bloat)</li>
        <li>Vector similarity search via <strong>FAISS</strong> (<code>IndexFlatIP</code>) &amp; cosine deduplication</li>
        <li>Grounded clinical synthesis via <strong>Google Gemini</strong> (<code>gemini-3.5-flash-lite</code>)</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔐 Per-Device Isolation &amp; S3 Persistence</h3>
      <ul>
        <li>Automatic <code>HttpOnly</code> device session cookie (<code>medinsight_device_id</code>)</li>
        <li>Strict device ownership checks on every report, PDF download, &amp; chat query</li>
        <li>Durable <strong>AWS S3</strong> storage for PDFs, FAISS indexes, &amp; per-PDF chat history</li>
        <li>Zero-config in-memory fallback for offline / local development</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>📊 Cloud-Native DevOps &amp; Observability</h3>
      <ul>
        <li>Automated <strong>GitHub Actions</strong> CI/CD: test → GHCR image build → <code>k3s</code> rollout</li>
        <li>Single-node <strong>k3s</strong> with Traefik Ingress, HPA autoscaling, &amp; PVC model cache</li>
        <li><strong>Prometheus</strong> scraping <code>/metrics</code> + pre-provisioned <strong>Grafana</strong> dashboard</li>
        <li><strong>Terraform</strong> IaC for EC2, S3, IAM, SSM secrets, &amp; optional <strong>Nagios</strong></li>
      </ul>
    </td>
  </tr>
</table>

---

## 🏗 System Architecture

```mermaid
flowchart LR
    User["👤 Browser / Device"] -->|HTTP :80| Ingress["Traefik Ingress (k3s)"]

    subgraph AWS["☁️ AWS Cloud (Free Tier Friendly)"]
        subgraph K3S["☸️ EC2 k3s Cluster"]
            Ingress -->|"/"| Node["🟢 Node.js Gateway & UI (:3000)"]
            Ingress -->|"/grafana"| Grafana["📈 Grafana (:3000)"]
            Node -->|"POST /index, /query"| RAG["🐍 Python FastAPI ONNX RAG (:8000)"]
            Prom["🔥 Prometheus (:9090)"] -->|"/metrics"| Node
            Prom -->|"/metrics"| RAG
            Grafana -->|PromQL| Prom
        end
        S3[("🪣 AWS S3\nuploads/ · chats/ · indexes/")]
        SSM["🔑 AWS SSM\nGEMINI_API_KEY"]
    end

    Node -->|Put/Get/Delete| S3
    RAG -->|Cache FAISS| S3
    SSM -.->|Boot Secret| K3S
    RAG -->|HTTPS| Gemini["✨ Google Gemini API"]
    GH["⚙️ GitHub Actions CI/CD"] -->|Test, Build & Push| GHCR["📦 GHCR"]
    GH -->|SSH kubectl rollout| K3S
```

---

## 🔄 How the RAG Pipeline Works

1. **Device Session & Upload (`frontend-node/server.js`):**
   - Each browser receives an isolated `medinsight_device_id` cookie.
   - Uploaded PDFs are stored in S3 at `uploads/<device_id>/<doc_id>/<filename>` and forwarded to the Python RAG service.
2. **Parsing & Sentence-Safe Chunking (`rag-service/rag_engine.py`):**
   - `PyMuPDF` extracts text per page and `smart_chunk_text()` splits on sentence boundaries into ~120-word overlapping chunks while preserving page numbers.
3. **ONNX Embedding & FAISS Indexing (`OnnxMiniLMEmbedder`):**
   - Encodes chunks with `sentence-transformers/multi-qa-MiniLM-L6-cos-v1` via `onnxruntime` + `tokenizers` (mean pooling + L2 normalization).
   - Builds a `faiss.IndexFlatIP` index and caches `index.faiss`, `embeddings.npy`, and `metadata.json` in memory + S3 (`indexes/<device_id>_<doc_id>/`).
4. **Retrieval, Deduplication & Synthesis:**
   - Queries retrieve the top 6 matches, drop near-duplicate chunks (`cosine similarity > 0.92`), sort chronologically by page, and prompt `gemini-3.5-flash-lite` to answer strictly from the document with `[Page X]` citations.
5. **Conversation & PDF Management:**
   - Q&A pairs and source snippets are saved per device in `chats/<device_id>/<doc_id>.json`, can be cleared anytime via **Clear Chat**, and original PDFs can be viewed or downloaded directly from S3.

---

## 🛠 Technology Stack

| Layer | Tools & Frameworks | Purpose |
| :--- | :--- | :--- |
| **Web UI & Gateway** | `Node.js 22`, `Express`, `Multer`, `@aws-sdk/client-s3`, `prom-client` | Clinical UI, device cookies, S3 uploads/chats, `/metrics` |
| **AI & Vector Search** | `Python 3.12`, `FastAPI`, `PyMuPDF`, `ONNX Runtime`, `tokenizers`, `FAISS`, `NumPy`, `google-genai` | PDF parsing, PyTorch-free embeddings, vector search, Gemini Q&A |
| **Containers & Orchestration** | `Docker`, `Docker Compose`, `k3s`, `Traefik`, `HPA`, `PVC` | Lightweight container isolation, routing, & auto-scaling |
| **CI/CD & Registry** | `GitHub Actions`, `GHCR` (`ghcr.io`) | Automated unit testing, image builds, & zero-downtime rollouts |
| **Cloud & IaC** | `Terraform >= 1.5`, `AWS EC2`, `AWS S3`, `AWS IAM`, `AWS SSM` | Automated server, storage, permissions, & secret provisioning |
| **Observability** | `Prometheus`, `Grafana`, `Nagios` *(optional)* | Live metrics scraping, pre-built dashboards, & HTTP health checks |

---

## 📁 Repository Layout

<details>
<summary><strong>Click to expand full directory structure</strong></summary>

```text
.
├── .github/workflows/
│   └── ci-cd.yml                  # Test -> Build & Push GHCR -> Deploy to k3s
├── frontend-node/
│   ├── Dockerfile                 # Multi-layer node:22-alpine image
│   ├── package.json
│   ├── server.js                  # Express API, device cookies, S3, /metrics
│   ├── public/                    # Clinical Workstation HTML/CSS/JS UI
│   └── tests/server.test.js       # Node.js built-in test runner suite
├── rag-service/
│   ├── Dockerfile                 # Slim Python 3.12 ONNX container
│   ├── requirements.txt
│   ├── main.py                    # FastAPI routes & Prometheus instrumentation
│   ├── rag_engine.py              # ONNX MiniLM, FAISS, S3 cache, Gemini Q&A
│   └── tests/test_rag.py          # Pytest suite (mocked embedder & Gemini)
├── k8s/
│   ├── configmap.yaml             # Non-secret defaults (local fallback)
│   ├── deployment.yaml            # Frontend & RAG Deployments + probes + limits
│   ├── hpa.yaml                   # CPU-based HorizontalPodAutoscaler
│   ├── ingress.yaml               # Traefik routes (/ -> UI, /grafana -> Grafana)
│   ├── pvc.yaml                   # 2Gi cache for Hugging Face ONNX weights
│   └── service.yaml               # Internal ClusterIP services
├── monitoring/
│   ├── prometheus-rbac.yaml       # ServiceAccount & ClusterRole
│   ├── prometheus-config.yaml     # Scrape jobs for Node.js, Python RAG, & pods
│   ├── prometheus-deploy.yaml     # Prometheus Deployment & Service
│   ├── prometheus-local.yml       # Local Docker Compose scrape config
│   └── grafana-deploy.yaml        # Grafana + provisioned datasource & dashboard
├── terraform/
│   ├── main.tf                    # Terraform & provider constraints
│   ├── variables.tf               # Region, instance_type, key_name, enable_nagios
│   ├── keypair.tf                 # RSA 4096 SSH key generation
│   ├── s3.tf                      # Private S3 bucket for PDFs, indexes & chats
│   ├── iam.tf                     # EC2 IAM Role & Policy (S3 + SSM read)
│   ├── ec2.tf                     # Ubuntu EC2 + 2GB swap + k3s bootstrap
│   ├── ec2_nagios.tf              # Optional Nagios EC2 (enable_nagios = true)
│   └── outputs.tf                 # Public IP, URL formats, bucket, SSH command
├── docker-compose.yml             # Full local stack (UI, RAG, Prometheus, Grafana)
└── .env.example                   # Environment template
```

</details>

---

## 💻 Local Development (Docker Compose)

> [!TIP]
> You can test the entire **UI + ONNX RAG + Prometheus + Grafana** stack locally on your machine with zero AWS cost.

**1. Configure environment variables:**
```bash
cp .env.example .env
```
Edit `.env` and add your **Google Gemini API Key**:
```env
GEMINI_API_KEY=your_google_gemini_api_key_here
GEMINI_MODEL_NAME=gemini-3.5-flash-lite
AWS_REGION=ap-south-1
S3_BUCKET=
```

**2. Build and launch all containers:**
```bash
docker compose up --build
```

**3. Open locally:**
| Service | Local URL | Notes |
| :--- | :--- | :--- |
| **MedInsight AI App** | `http://localhost:3000` | Upload PDFs & query with saved local session |
| **Prometheus** | `http://localhost:9090` | Check **Status → Targets** (`UP`) |
| **Grafana** | `http://localhost:3001` | Login: `admin` / `admin` |

<details>
<summary><strong>Running Unit Tests Outside Docker</strong></summary>

```bash
# Node.js gateway & per-device isolation tests
cd frontend-node
npm install
npm test

# Python RAG engine & FastAPI tests
cd ../rag-service
pip install -r requirements.txt pytest httpx
pytest -v
```

</details>

---

## ☁️ Cloud Deployment (AWS + Terraform + CI/CD)

### Prerequisites
- **AWS CLI v2** configured (`aws configure`) with permissions for EC2, S3, IAM, SSM, and VPC
- **Terraform** (`>= 1.5.0`)
- **Google Gemini API Key**
- **GitHub Repository** with Actions & GitHub Container Registry (`ghcr.io`)

### Step 1 — Store Secrets in AWS SSM Parameter Store
```bash
aws ssm put-parameter \
  --name "GEMINI_API_KEY" \
  --value "your_google_gemini_api_key_here" \
  --type "SecureString" \
  --region ap-south-1
```
*(Optional, only if enabling Nagios later: also store `NAGIOS_USER` and `NAGIOS_PASS` in SSM.)*

### Step 2 — Provision Infrastructure with Terraform
```bash
cd terraform
terraform init
terraform apply
```
Terraform prompts securely for `grafana_admin_password`, creates the private S3 bucket, IAM instance profile, SSH key (`terraform/medinsight-k3s-key.pem`), and an Ubuntu EC2 (`t3.small` with 2 GB swap + `k3s`).

### Step 3 — Configure GitHub Actions Secrets & Variables
In your GitHub repo go to **Settings → Secrets and variables → Actions**:
- **Repository Secrets:**
  - `EC2_HOST` → `<EC2_PUBLIC_IP>` (from `terraform output`)
  - `EC2_SSH_KEY` → full contents of `terraform/medinsight-k3s-key.pem`
- **Repository Variable:**
  - `ENABLE_AWS_DEPLOY` → `true`

Push to `main` to run tests, build & push Docker images to `ghcr.io/<github_owner>/...`, and roll out pods on `k3s`.

> [!IMPORTANT]
> After the first workflow build, ensure both GHCR packages (`medinsight-frontend` and `medinsight-rag`) are set to **Public** under your GitHub **Packages** settings (or configure an `imagePullSecret` in `k8s/deployment.yaml`) so `k3s` can pull them cleanly.

### Step 4 — Access Endpoints Format
Replace `<EC2_PUBLIC_IP>` with your running instance's IPv4 address:

| Component | Access Format |
| :--- | :--- |
| **MedInsight AI App** | `http://<EC2_PUBLIC_IP>` |
| **Grafana Dashboard** | `http://<EC2_PUBLIC_IP>/grafana` *(Dashboards → MedInsight → MedInsight AI Overview)* |
| **Prometheus UI** | `ssh -i terraform/medinsight-k3s-key.pem -L 9090:localhost:9090 ubuntu@<EC2_PUBLIC_IP> "kubectl port-forward svc/prometheus-service 9090:9090"` → `http://localhost:9090` |
| **Nagios *(Optional)*** | Run `terraform apply -var="enable_nagios=true"` → `http://<NAGIOS_PUBLIC_IP>` |

---

## 📡 API Reference

<details>
<summary><strong>Node.js Gateway (<code>frontend-node/server.js</code>) &amp; Python RAG (<code>rag-service/main.py</code>) Endpoints</strong></summary>

#### Node.js Gateway (`:3000`)
| Method & Path | Description |
| :--- | :--- |
| `GET /` | Serves the web UI and issues the `medinsight_device_id` cookie |
| `GET /api/health` | Checks gateway, S3 configuration, and Python RAG health |
| `GET /api/reports` | Lists PDF reports belonging to the current device |
| `POST /api/upload` | Stores PDF in S3 (`uploads/<device_id>/<doc_id>/`) &amp; indexes via `rag-service` |
| `POST /api/chat` | Queries `rag-service` &amp; persists Q&amp;A + citations (`chats/<device_id>/<doc_id>.json`) |
| `GET /api/reports/:docId/chat` | Restores saved conversation history for a device-owned PDF |
| `DELETE /api/reports/:docId/chat` | Clears chat history for a device-owned PDF (PDF remains intact) |
| `GET /api/reports/:docId/pdf` | Streams PDF inline or as attachment (`?download=1`) |
| `GET /metrics` | Exposes `medinsight_node_*` Prometheus metrics |

#### Python RAG Microservice (`:8000`)
| Method & Path | Description |
| :--- | :--- |
| `GET /health` | Reports embedding model, Gemini model, S3 status, &amp; key availability |
| `POST /index` | Extracts PDF text, generates ONNX embeddings, &amp; builds FAISS index |
| `POST /index-s3` | Indexes a PDF directly from AWS S3 |
| `POST /query` | Runs FAISS similarity search, deduplication, &amp; Gemini synthesis |
| `GET /metrics` | Exposes `medinsight_rag_*` &amp; FastAPI HTTP metrics |

</details>

---

## 🧹 Cost Control & Cleanup

- **Pause without destroying:** Stop the EC2 instance in the **AWS EC2 Console** when not testing. When restarted, update `EC2_HOST` in GitHub Secrets if AWS assigns a new public IP.
- **Complete teardown:** Run `terraform destroy` inside `terraform/` to remove the EC2 instance, S3 bucket, IAM role/profile, security groups, and key pair.
