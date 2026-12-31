# Lets GitHub Actions deploy the API and the web app without AWS keys. Applied by hand, never by the
# workflow, so a workflow can't widen its own permissions:
#
#   terraform init -backend-config=../../apps/backend/iac/terraform/backend.hcl && terraform apply

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    key          = "github/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region              = local.region
  profile             = "matheus"
  allowed_account_ids = [local.account_id]

  default_tags {
    tags = {
      Project   = "herald"
      Service   = "github-deploy"
      ManagedBy = "terraform"
    }
  }
}

locals {
  account_id = "507754063151"
  region     = "us-east-1"
  name       = "herald-api"
  state      = "arn:aws:s3:::herald-tf-state-${local.account_id}"
  api_id     = one(data.aws_apigatewayv2_apis.herald.ids)

  # GitHub puts the owner's and repository's IDs in the subject, so a new repository
  # that takes over the name doesn't match. Only pushes to master do.
  subject = "repo:MatheusDev20@55402924/herald@1437890770:ref:refs/heads/master"
}

data "aws_apigatewayv2_apis" "herald" {
  name = local.name
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.subject]
    }
  }
}

# Enough to update what already exists. Creating or replacing the function, its role or
# the gateway is done from a computer, with `pnpm deploy:api`.
data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "FindState"
    actions   = ["s3:ListBucket"]
    resources = [local.state]
  }

  statement {
    sid       = "State"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${local.state}/api/terraform.tfstate", "${local.state}/api/terraform.tfstate.tflock"]
  }

  statement {
    sid       = "ReleaseStateLock"
    actions   = ["s3:DeleteObject"]
    resources = ["${local.state}/api/terraform.tfstate.tflock"]
  }

  statement {
    sid = "Function"
    actions = [
      "lambda:Get*",
      "lambda:List*",
      "lambda:TagResource",
      "lambda:UntagResource",
      "lambda:UpdateFunctionCode",
      "lambda:UpdateFunctionConfiguration",
    ]
    resources = ["arn:aws:lambda:${local.region}:${local.account_id}:function:${local.name}"]
  }

  statement {
    sid       = "ReadFunctionRole"
    actions   = ["iam:GetRole", "iam:ListAttachedRolePolicies", "iam:ListRolePolicies"]
    resources = ["arn:aws:iam::${local.account_id}:role/${local.name}-role"]
  }

  statement {
    sid       = "KeepFunctionRole"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${local.account_id}:role/${local.name}-role"]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }

  statement {
    sid       = "FindLogGroup"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid       = "LogGroup"
    actions   = ["logs:ListTagsForResource", "logs:PutRetentionPolicy"]
    resources = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/${local.name}"]
  }

  statement {
    sid       = "Gateway"
    actions   = ["apigateway:GET", "apigateway:PATCH"]
    resources = ["arn:aws:apigateway:${local.region}::/apis/${local.api_id}"]
  }

  statement {
    sid       = "GatewayRoutes"
    actions   = ["apigateway:GET", "apigateway:PATCH", "apigateway:POST", "apigateway:DELETE"]
    resources = ["arn:aws:apigateway:${local.region}::/apis/${local.api_id}/*"]
  }
}

resource "aws_iam_role" "deploy" {
  name               = "${local.name}-github-deploy"
  description        = "GitHub Actions deploys the Herald API with this, from master only"
  assume_role_policy = data.aws_iam_policy_document.trust.json
}

resource "aws_iam_role_policy" "deploy" {
  name   = "deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

# The web app's workflow only uploads files. It can't change the bucket or CloudFront.
data "aws_iam_policy_document" "deploy_web" {
  statement {
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::herald-web-${local.account_id}/*"]
  }
}

resource "aws_iam_role" "deploy_web" {
  name               = "herald-web-github-deploy"
  description        = "GitHub Actions uploads the Herald web app with this, from master only"
  assume_role_policy = data.aws_iam_policy_document.trust.json
}

resource "aws_iam_role_policy" "deploy_web" {
  name   = "deploy"
  role   = aws_iam_role.deploy_web.id
  policy = data.aws_iam_policy_document.deploy_web.json
}

output "role_arn" {
  description = "Role for .github/workflows/deploy-api.yml."
  value       = aws_iam_role.deploy.arn
}

output "web_role_arn" {
  description = "Role for .github/workflows/deploy-web.yml."
  value       = aws_iam_role.deploy_web.arn
}
