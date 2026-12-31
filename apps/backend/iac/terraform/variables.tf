variable "aws_account_id" {
  description = "The only AWS account this may touch: the personal \"matheus\" one."
  type        = string
  default     = "507754063151"
}

variable "aws_profile" {
  description = "AWS CLI profile. Set here so an AWS_PROFILE left in the shell is ignored. Empty in GitHub Actions, which has its own credentials."
  type        = string
  default     = "matheus"
}

variable "aws_region" {
  description = "Region the API is deployed to."
  type        = string
  default     = "us-east-1"
}

variable "database_url" {
  description = "Postgres URL for the API. While empty, the API starts but every query fails with a 500."
  type        = string
  sensitive   = true
  default     = ""
}
