variable "aws_region" {
  description = "AWS region to deploy into"
  type        = string
  default     = "ap-south-1"
}

variable "instance_type" {
  description = "EC2 instance type (t3.micro or t2.micro for AWS Free Tier)"
  type        = string
  default     = "t3.micro"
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
  description = "Initial Grafana admin password"
  type        = string
  sensitive   = true
  default     = "MedInsightAdmin123!"
}
