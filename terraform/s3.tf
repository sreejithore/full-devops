data "aws_caller_identity" "current" {}

locals {
  s3_bucket_name = "medinsight-pdfs-${data.aws_caller_identity.current.account_id}-${var.aws_region}"
}

resource "aws_s3_bucket" "medinsight_storage" {
  bucket        = local.s3_bucket_name
  force_destroy = true

  tags = {
    Name      = "medinsight-pdf-storage"
    ManagedBy = "Terraform"
  }
}

resource "aws_s3_bucket_public_access_block" "medinsight_storage" {
  bucket = aws_s3_bucket.medinsight_storage.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
