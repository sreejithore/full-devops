resource "aws_security_group" "nagios_sg" {
  count       = var.enable_nagios ? 1 : 0
  name_prefix = "nagios-sg-"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    from_port   = 80
    to_port     = 80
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
    Name = "nagios-security-group"
  }
}

resource "aws_instance" "nagios_server" {
  count                  = var.enable_nagios ? 1 : 0
  ami                    = data.aws_ami.ubuntu_2204.id
  instance_type          = "t3.micro"
  key_name               = aws_key_pair.medinsight_keypair.key_name
  vpc_security_group_ids = [aws_security_group.nagios_sg[0].id]
  iam_instance_profile   = aws_iam_instance_profile.medinsight_profile.name
  depends_on             = [aws_instance.k3s_server]

  user_data = <<-EOF
    #!/bin/bash
    exec > /var/log/user-data.log 2>&1
    set -eux

    apt-get update -y
    apt-get install -y ca-certificates curl unzip

    curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "/tmp/awscliv2.zip"
    unzip -q /tmp/awscliv2.zip -d /tmp
    /tmp/aws/install

    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    sh /tmp/get-docker.sh
    systemctl enable --now docker

    NAGIOS_USER=$(aws ssm get-parameter --name "NAGIOS_USER" --with-decryption --query Parameter.Value --output text --region ${var.aws_region})
    NAGIOS_PASS=$(aws ssm get-parameter --name "NAGIOS_PASS" --with-decryption --query Parameter.Value --output text --region ${var.aws_region})

    TARGET_IP="${aws_instance.k3s_server.public_ip}"
    cat <<CONFIG > /tmp/medinsight.cfg
    define host {
        use                   linux-server
        host_name             medinsight-k3s
        alias                 MedInsight Node.js + Python RAG
        address               $TARGET_IP
        check_command         check_http!-u /api/health -p 80
        max_check_attempts    3
        check_period          24x7
        notification_interval 5
        notification_period   24x7
    }

    define service {
        use                     generic-service
        host_name               medinsight-k3s
        service_description     MedInsight Health Endpoint
        check_command           check_http!-u /api/health -p 80
    }
    CONFIG

    chown 1000:1000 /tmp/medinsight.cfg
    chmod 644 /tmp/medinsight.cfg

    docker run -d \
      --name nagios \
      --restart unless-stopped \
      -p 80:80 \
      -v /tmp/medinsight.cfg:/opt/nagios/etc/servers/medinsight.cfg \
      -e NAGIOSADMIN_USER="$NAGIOS_USER" \
      -e NAGIOSADMIN_PASS="$NAGIOS_PASS" \
      jasonrivers/nagios:latest

    sleep 10
    docker exec nagios sed -i 's|#cfg_dir=/opt/nagios/etc/servers|cfg_dir=/opt/nagios/etc/servers|' /opt/nagios/etc/nagios.cfg
    docker restart nagios
  EOF

  tags = {
    Name      = "nagios-monitor-instance"
    ManagedBy = "Terraform"
  }
}
