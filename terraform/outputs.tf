output "k3s_public_ip" {
  description = "Public IP of the AWS k3s EC2 instance"
  value       = aws_instance.k3s_server.public_ip
}

output "app_url" {
  description = "MedInsight Node.js UI URL"
  value       = "http://${aws_instance.k3s_server.public_ip}"
}

output "grafana_url" {
  description = "Grafana Live Monitoring Dashboard URL"
  value       = "http://${aws_instance.k3s_server.public_ip}/grafana"
}

output "s3_bucket_name" {
  description = "S3 Bucket created for PDF & FAISS index storage"
  value       = aws_s3_bucket.medinsight_storage.bucket
}

output "ssh_command_k3s" {
  description = "SSH command for k3s EC2 node"
  value       = "ssh -i ${path.module}/${aws_key_pair.medinsight_keypair.key_name}.pem ubuntu@${aws_instance.k3s_server.public_ip}"
}

output "nagios_url" {
  description = "Nagios Web UI URL (only if enable_nagios = true)"
  value       = var.enable_nagios ? "http://${aws_instance.nagios_server[0].public_ip}" : "Disabled (set enable_nagios=true to launch)"
}
