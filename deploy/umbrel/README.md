# Umbrel proxy stream cleanup

The Umbrel app proxy can leave a request to CLIProxyAPI open when a client disconnects after uploading the request body. This patch closes the upstream request if the downstream response closes early. It applies to the Umbrel proxy in front of CLIProxyAPI.

Generate and test the replacement module from the pinned Umbrel image. Run these commands from this directory.

```sh
set -eu
image='getumbrel/app-proxy@sha256:ec0de0b944a2e63d52fdd82b3760d90a35f8b442d17a8407afdee3af3e842d5a'
work=$(mktemp -d)
docker run --rm --network none --entrypoint cat "$image" /app/utils/proxy.js > "$work/original.js"
patch --batch --forward --fuzz=0 -o "$work/proxy.js" "$work/original.js" app-proxy-stream-cleanup.patch
timeout 10s docker run --rm --network none \
  -v "$work/proxy.js:/app/utils/proxy.js:ro" \
  -v "$PWD/test-stream-cleanup.cjs:/test-stream-cleanup.cjs:ro" \
  --entrypoint node "$image" /test-stream-cleanup.cjs
```

In the CLIProxyAPI Compose project, bind-mount the generated file as `/app/utils/proxy.js:ro` on the Umbrel `app_proxy` service. Keep the module in a persistent directory and recreate only that service with `docker compose up -d --no-deps app_proxy`. To roll back, remove this mount and recreate the service again.
