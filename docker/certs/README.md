# Extra CA certificates for the image build (optional)

Behind a TLS-inspecting proxy (e.g. Zscaler), `npm ci` cannot download Prisma's engine binaries
unless the proxy's root CA is trusted. Copy that CA here (PEM, `*.crt`) before `docker build`:

```sh
cp /usr/local/share/ca-certificates/zscaler-root.crt docker/certs/
```

Certificates in this folder are trusted **only in the build stages** (`deps`, `prisma-cli`, `build`);
the runtime image trusts the standard Debian CAs only. `*.crt` files here are git-ignored.
Builds on networks without TLS inspection (CI, AWS CodeBuild) need nothing here.
