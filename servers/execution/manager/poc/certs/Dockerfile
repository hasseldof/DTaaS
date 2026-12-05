FROM alpine:3.21
RUN apk add --no-cache openssl ca-certificates && update-ca-certificates
COPY gen-certs.sh /usr/local/bin/gen-certs.sh
RUN chmod +x /usr/local/bin/gen-certs.sh
ENTRYPOINT ["/bin/sh", "/usr/local/bin/gen-certs.sh"]
