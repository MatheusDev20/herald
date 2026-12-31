terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # The bucket and profile come from backend.hcl. See backend.hcl.example.
  backend "s3" {
    key          = "api/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile == "" ? null : var.aws_profile
  # Refuses to plan or apply against any other account, whatever the credentials.
  allowed_account_ids = [var.aws_account_id]

  default_tags {
    tags = {
      Project   = "herald"
      Service   = "api"
      ManagedBy = "terraform"
    }
  }
}
