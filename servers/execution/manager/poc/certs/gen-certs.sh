#!/bin/sh
set -eu

mkdir -p /certs

if [ ! -f /certs/unseal.key ]; then
  head -c 32 /dev/urandom > /certs/unseal.key
fi

if [ ! -f /certs/ca.crt ] || [ ! -f /certs/server.crt ] || [ ! -f /certs/client.crt ]; then
  cat > /tmp/openssl-san.cnf << 'EOF'
[req]
distinguished_name = req_distinguished_name
req_extensions = v3_san
prompt = no

[req_distinguished_name]
CN = dtaas-poc-server

[v3_san]
subjectAltName = DNS:docker-remote-tls,DNS:test-stubs,DNS:localhost,IP:127.0.0.1
extendedKeyUsage = serverAuth
EOF

  cat > /tmp/openssl-client.cnf << 'EOF'
[req]
distinguished_name = req_distinguished_name
req_extensions = v3_client
prompt = no

[req_distinguished_name]
CN = dtaas-execution-manager-client

[v3_client]
extendedKeyUsage = clientAuth
EOF

  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -keyout /certs/ca.key -out /certs/ca.crt \
    -subj "/CN=DTaaS PoC Root CA" 2>/dev/null

  openssl req -newkey rsa:2048 -nodes \
    -keyout /certs/server.key -out /tmp/server.csr \
    -config /tmp/openssl-san.cnf 2>/dev/null
  openssl x509 -req -in /tmp/server.csr -CA /certs/ca.crt -CAkey /certs/ca.key -CAcreateserial \
    -out /certs/server.crt -days 3650 -extensions v3_san -extfile /tmp/openssl-san.cnf 2>/dev/null

  openssl req -newkey rsa:2048 -nodes \
    -keyout /certs/client.key -out /tmp/client.csr \
    -config /tmp/openssl-client.cnf 2>/dev/null
  openssl x509 -req -in /tmp/client.csr -CA /certs/ca.crt -CAkey /certs/ca.key -CAcreateserial \
    -out /certs/client.crt -days 3650 -extensions v3_client -extfile /tmp/openssl-client.cnf 2>/dev/null

  rm -f /tmp/server.csr /tmp/client.csr /tmp/openssl-san.cnf /tmp/openssl-client.cnf
fi

cat /etc/ssl/certs/ca-certificates.crt /certs/ca.crt > /certs/ca-bundle.crt
chmod 644 /certs/*
echo "PoC certificates ready in /certs"
