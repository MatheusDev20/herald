# Where the web app is served from. Applied by hand; the files are uploaded by ../upload.sh:
#
#   terraform init -backend-config=../../../backend/iac/terraform/backend.hcl && terraform apply

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    key          = "web/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region              = "us-east-1"
  profile             = "matheus"
  allowed_account_ids = ["507754063151"]

  default_tags {
    tags = {
      Project   = "herald"
      Service   = "web"
      ManagedBy = "terraform"
    }
  }
}

data "aws_apigatewayv2_apis" "herald" {
  name = "herald-api"
}

data "aws_apigatewayv2_api" "herald" {
  api_id = one(data.aws_apigatewayv2_apis.herald.ids)
}

module "site" {
  source = "git::https://github.com/MatheusDev20/terraform-modules.git//static-site?ref=v0.3.0"

  name        = "herald-web"
  bucket_name = "herald-web-507754063151"
  # The browser only ever talks to one address, so the session cookie works without CORS.
  api_url = data.aws_apigatewayv2_api.herald.api_endpoint
}

output "url" {
  description = "Address of the web app."
  value       = module.site.url
}
