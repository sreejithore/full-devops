data "aws_vpc" "default" {
  default = true
}

data "aws_ami" "ubuntu_2204" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

resource "aws_security_group" "k3s_sg" {
  name_prefix = "medinsight-k3s-sg-"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "SSH access"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTP via k3s Traefik Ingress (UI + Grafana)"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTPS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "medinsight-k3s-sg"
  }
}

resource "aws_instance" "k3s_server" {
  ami                    = data.aws_ami.ubuntu_2204.id
  instance_type          = var.instance_type
  key_name               = aws_key_pair.medinsight_keypair.key_name
  vpc_security_group_ids = [aws_security_group.k3s_sg.id]
  iam_instance_profile   = aws_iam_instance_profile.medinsight_profile.name

  root_block_device {
    volume_size = 25
    volume_type = "gp3"
  }

  user_data = <<-EOF
    #!/bin/bash
    exec > /var/log/user-data.log 2>&1
    set -eux

    # 1. Create 2GB swap so 1GB RAM Free Tier EC2 does not OOM on PyTorch/MiniLM
    if [ ! -f /swapfile ]; then
      fallocate -l 2G /swapfile
      chmod 600 /swapfile
      mkswap /swapfile
      swapon /swapfile
      echo '/swapfile none swap sw 0 0' >> /etc/fstab
    fi

    # 2. Install base packages & AWS CLI v2
    apt-get update -y
    apt-get install -y ca-certificates curl unzip
    curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "/tmp/awscliv2.zip"
    unzip -q /tmp/awscliv2.zip -d /tmp
    /tmp/aws/install
    rm -rf /tmp/aws /tmp/awscliv2.zip

    # 3. Install lightweight Kubernetes (k3s) with built-in Traefik Ingress
    curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="server --disable=servicelb --write-kubeconfig-mode=644" sh -

    # Wait for k3s node readiness
    until kubectl get nodes | grep -q " Ready"; do
      sleep 5
    done

    # Allow ubuntu user to run kubectl without sudo
    mkdir -p /home/ubuntu/.kube /home/ubuntu/medinsight/k8s /home/ubuntu/medinsight/monitoring
    cp /etc/rancher/k3s/k3s.yaml /home/ubuntu/.kube/config
    chown -R ubuntu:ubuntu /home/ubuntu/.kube /home/ubuntu/medinsight

    # 4. Pull GEMINI_API_KEY from AWS SSM Parameter Store and create K8s secret/config
    GEMINI_KEY=$(aws ssm get-parameter --name "GEMINI_API_KEY" --with-decryption --query Parameter.Value --output text --region ${var.aws_region})

    kubectl create secret generic medinsight-secrets \
      --from-literal=GEMINI_API_KEY="$GEMINI_KEY" \
      --from-literal=GRAFANA_ADMIN_PASSWORD="${var.grafana_admin_password}" \
      --dry-run=client -o yaml | kubectl apply -f -

    kubectl create configmap medinsight-config \
      --from-literal=AWS_REGION="${var.aws_region}" \
      --from-literal=S3_BUCKET="${aws_s3_bucket.medinsight_storage.bucket}" \
      --from-literal=RAG_SERVICE_URL="http://medinsight-rag-service:8000" \
      --from-literal=PORT="3000" \
      --dry-run=client -o yaml | kubectl apply -f -

    echo "k3s node initialized and ready for CI/CD deployment."
  EOF

  tags = {
    Name      = "medinsight-k3s-node"
    ManagedBy = "Terraform"
  }
}
