ui = false
disable_mlock = true

api_addr     = "http://openbao:8200"
cluster_addr = "http://openbao:8201"

listener "tcp" {
  address     = "0.0.0.0:8200"
  tls_disable = true
}

storage "raft" {
  path    = "/openbao/file"
  node_id = "dtaas-em-poc-1"
}

seal "static" {
  current_key_id = "2026-12-static-v1"
  current_key    = "file:///certs/unseal.key"
}
