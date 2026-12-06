variable "aws_region" {
  description = "AWS region to deploy into"
  type        = string
  default     = "ap-south-1"
}

variable "instance_type" {
  description = "EC2 instance type (t3.small 2GB RAM recommended for k3s + Prometheus + Grafana; t3.micro is 1GB RAM)"
  type        = string
  default     = "t3.small"
}

variable "key_name" {
  description = "EC2 SSH key pair name"
  type        = string
  default     = "medinsight-k3s-key"
}

variable "enable_nagios" {
  description = "Set true to launch a separate Nagios monitoring EC2 instance (uses extra EC2 hours)"
  type        = bool
  default     = false
}

variable "grafana_admin_password" {
  description = "Initial Grafana admin password (set via TF_VAR_grafana_admin_password or prompt)"
  type        = string
  sensitive   = true
}
