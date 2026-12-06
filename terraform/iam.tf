data "aws_iam_policy_document" "ec2_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "medinsight_ec2_role" {
  name_prefix        = "medinsight-ec2-role-"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume_role.json
}

data "aws_iam_policy_document" "medinsight_permissions" {
  statement {
    sid     = "AllowReadSSMParameters"
    actions = ["ssm:GetParameter"]
    resources = [
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/GEMINI_API_KEY",
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/NAGIOS_USER",
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/NAGIOS_PASS",
    ]
  }

  statement {
    sid = "AllowS3PDFStorage"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
    ]
    resources = [
      aws_s3_bucket.medinsight_storage.arn,
      "${aws_s3_bucket.medinsight_storage.arn}/*",
    ]
  }
}

resource "aws_iam_role_policy" "medinsight_policy" {
  name_prefix = "medinsight-ec2-policy-"
  role        = aws_iam_role.medinsight_ec2_role.id
  policy      = data.aws_iam_policy_document.medinsight_permissions.json
}

resource "aws_iam_instance_profile" "medinsight_profile" {
  name_prefix = "medinsight-profile-"
  role        = aws_iam_role.medinsight_ec2_role.name
}
