terraform {
  required_version = "~> 1.17"

  cloud {
    organization = "willsawyerrrr-dev"

    workspaces {
      name = "personal-shopper-grafana"
    }
  }

  required_providers {
    grafana = {
      source  = "grafana/grafana"
      version = "~> 5.3"
    }
  }
}

provider "grafana" {
  url = "https://willsawyerrrrdev.grafana.net"
}

# Every `service.name` Personal Shopper sends telemetry as, in namespace `personal-shopper`.
locals {
  services = {
    "server"    = "server"
    "ios"       = "native"
    "ios-share" = "native"
  }
}

module "service" {
  source   = "git::https://github.com/willsawyerrrr/platform.git//terraform/modules/grafana-service?ref=main"
  for_each = local.services

  service_namespace = "personal-shopper"
  service_name      = each.key
  kind              = each.value
  folder_uid        = "services"
}

module "app" {
  source = "git::https://github.com/willsawyerrrr/platform.git//terraform/modules/grafana-app?ref=main"

  service_namespace = "personal-shopper"
  title             = "Personal Shopper"
  services          = local.services
  folder_uid        = "services"
}

moved {
  from = module.server
  to   = module.service["server"]
}

moved {
  from = module.ios
  to   = module.service["ios"]
}

moved {
  from = module.ios_share
  to   = module.service["ios-share"]
}
