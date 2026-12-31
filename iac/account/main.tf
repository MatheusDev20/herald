# Emails when the whole AWS account, not only Herald, costs more than expected in a month.
# It only warns: nothing is stopped. Applied by hand:
#
#   terraform init -backend-config=../../apps/backend/iac/terraform/backend.hcl
#   TF_VAR_alert_email=you@example.com terraform apply

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    key          = "account/terraform.tfstate"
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
      Service   = "account"
      ManagedBy = "terraform"
    }
  }
}

variable "alert_email" {
  description = "Who gets the alerts. No default, because this repository is public."
  type        = string
}

variable "monthly_limit_usd" {
  description = "Monthly cost, in US dollars, that triggers the alerts."
  type        = number
  default     = 5
}

resource "aws_budgets_budget" "monthly" {
  name         = "monthly-account-cost"
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = tostring(var.monthly_limit_usd)
  limit_unit   = "USD"

  # Once when the month is heading over the limit, and once when it gets there.
  dynamic "notification" {
    for_each = ["FORECASTED", "ACTUAL"]

    content {
      notification_type          = notification.value
      comparison_operator        = "GREATER_THAN"
      threshold                  = 100
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = [var.alert_email]
    }
  }
}
