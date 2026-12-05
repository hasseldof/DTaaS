#!/bin/sh
set -eu

export BAO_ADDR="http://openbao:8200"

i=0
while [ "$i" -lt 60 ]; do
  rc=0
  bao status >/dev/null 2>&1 || rc=$?
  if [ "$rc" = "0" ] || [ "$rc" = "2" ]; then
    break
  fi
  i=$((i + 1))
  sleep 1
done

mkdir -p /openbao-auth

if [ -f /openbao-auth/.initialized ] && [ -s /openbao-auth/role_id ] && [ -s /openbao-auth/secret_id ]; then
  echo "OpenBao PoC already initialized."
  exit 0
fi

status_out="$(bao status 2>&1 || true)"
is_init="$(printf '%s\n' "$status_out" | awk '/^Initialized/ {print $2}' || true)"

if [ "$is_init" != "true" ]; then
  init_out="$(bao operator init -recovery-shares=1 -recovery-threshold=1)"
  ROOT_TOKEN="$(printf '%s\n' "$init_out" | awk '/Initial Root Token:/ {print $NF}')"
  printf '%s' "$ROOT_TOKEN" > /openbao-auth/.root-token
else
  ROOT_TOKEN="$(cat /openbao-auth/.root-token)"
fi

export BAO_TOKEN="$ROOT_TOKEN"

# Wait briefly until unsealed
j=0
while [ "$j" -lt 30 ]; do
  if bao status >/dev/null 2>&1; then
    break
  fi
  j=$((j + 1))
  sleep 1
done

if ! bao secrets list | grep -q '^secret/'; then
  bao secrets enable -path=secret kv-v2
fi

if ! bao auth list | grep -q '^approle/'; then
  bao auth enable approle
fi

cat > /tmp/em-policy.hcl << 'EOF'
path "secret/data/em/managed/*" {
  capabilities = ["create", "read", "update"]
}
path "secret/metadata/em/managed/*" {
  capabilities = ["read", "delete"]
}
path "secret/data/platform/*" {
  capabilities = ["read"]
}
EOF

bao policy write execution-manager /tmp/em-policy.hcl
rm -f /tmp/em-policy.hcl

bao write auth/approle/role/execution-manager \
  token_policies="execution-manager" \
  token_ttl="10m" \
  token_max_ttl="1h" \
  secret_id_ttl="0"

bao read -field=role_id auth/approle/role/execution-manager/role-id > /openbao-auth/role_id
bao write -field=secret_id -f auth/approle/role/execution-manager/secret-id > /openbao-auth/secret_id

escape_pem() {
  awk '{printf "%s\\n", $0}' "$1"
}

CA_ESC="$(escape_pem /certs/ca.crt)"
CERT_ESC="$(escape_pem /certs/client.crt)"
KEY_ESC="$(escape_pem /certs/client.key)"

printf '{"kind":"tls_client_cert","ca":"%s","cert":"%s","key":"%s"}\n' \
  "$CA_ESC" "$CERT_ESC" "$KEY_ESC" | bao kv put secret/platform/docker-tls -

chmod 644 /openbao-auth/role_id /openbao-auth/secret_id
touch /openbao-auth/.initialized
echo "OpenBao PoC initialized with AppRole and platform secrets."
