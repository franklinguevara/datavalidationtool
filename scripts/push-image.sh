#!/bin/sh
# Push the DVT image to Amazon ECR (docs/deploy-aws.md §1).
#   scripts/push-image.sh <ACCOUNT_ID> <REGION> [TAG]
# TAG defaults to the current git commit. Load an exported image first if needed:
#   gunzip -c dist/dvt-<TAG>-linux-amd64.tar.gz | docker load
# Needs the AWS CLI v2 signed in (`aws sso login` or credentials) with ECR push rights.
set -eu
ACCOUNT_ID=${1:?usage: push-image.sh <ACCOUNT_ID> <REGION> [TAG]}
REGION=${2:?usage: push-image.sh <ACCOUNT_ID> <REGION> [TAG]}
TAG=${3:-$(git rev-parse --short HEAD)}
REGISTRY="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"

# Behind a TLS-inspecting proxy (Zscaler) the AWS CLI's bundled CA list fails; the system store includes the proxy CA.
if [ -z "${AWS_CA_BUNDLE:-}" ] && [ -f /etc/ssl/certs/ca-certificates.crt ]; then
  export AWS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt
fi

docker image inspect "dvt:$TAG" >/dev/null 2>&1 || { echo "image dvt:$TAG not found (build it or docker load the export)"; exit 1; }
aws ecr describe-repositories --region "$REGION" --repository-names dvt >/dev/null 2>&1 \
  || aws ecr create-repository --region "$REGION" --repository-name dvt --image-scanning-configuration scanOnPush=true >/dev/null
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"
docker tag "dvt:$TAG" "$REGISTRY/dvt:$TAG"
docker push "$REGISTRY/dvt:$TAG"
echo "pushed $REGISTRY/dvt:$TAG  ->  use it as \"image\" in infra/ecs-task-definition.json"
