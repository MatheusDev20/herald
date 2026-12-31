locals {
  name = "herald-api"

  # The API refuses to start without a URL, so give it one that never resolves.
  database_url = var.database_url != "" ? var.database_url : "postgres://none:none@database-not-configured.invalid:5432/herald"
}

# Protects tenant creation (X-Admin-Key). Read it with: terraform output -raw admin_key
resource "random_password" "admin_key" {
  length  = 40
  special = false
}

module "lambda" {
  source = "git::https://github.com/MatheusDev20/terraform-modules.git//lambda-wrapper?ref=v0.2.0"

  function_name = local.name
  description   = "Herald API (NestJS)"

  source_dir = "${path.module}/../../dist-lambda"
  handler    = "index.handler"
  runtime    = "nodejs24.x"

  # Hashing one password takes 128 MB, and CPU grows with memory.
  memory_size = 1024
  # Just under the 30 seconds API Gateway waits.
  timeout = 29

  environment_variables = {
    NODE_ENV     = "production"
    DATABASE_URL = local.database_url
    ADMIN_KEY    = random_password.admin_key.result
  }
}

module "gateway" {
  source = "git::https://github.com/MatheusDev20/terraform-modules.git//api-gateway-lambda?ref=v0.2.0"

  name                 = local.name
  description          = "Herald API"
  lambda_function_name = module.lambda.function_name
  lambda_invoke_arn    = module.lambda.invoke_arn
}
