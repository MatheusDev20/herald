output "api_url" {
  description = "Public URL of the API."
  value       = module.gateway.api_endpoint
}

output "admin_key" {
  description = "Value for the X-Admin-Key header."
  value       = random_password.admin_key.result
  sensitive   = true
}

output "log_group_name" {
  description = "CloudWatch log group of the API."
  value       = module.lambda.log_group_name
}
