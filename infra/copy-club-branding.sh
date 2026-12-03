#!/usr/bin/env bash
set -euo pipefail

storage_account="${1:?storage account required}"
asset_dir="$(mktemp -d)"
trap 'rm -rf -- "$asset_dir"' EXIT

# The deployment principal already uses the storage account's management-plane
# listKeys permission in Bicep. Let Azure CLI obtain the key without printing it.
az storage blob list \
  --account-name "$storage_account" --auth-mode key --container-name public \
  --prefix club_ --query '[].name' -o tsv > "$asset_dir/branding-list"

while IFS= read -r name; do
  [[ "$name" =~ ^club_[[:alnum:]_-]+(\.jpg|_(180|192|512)\.png)$ ]] || continue
  if [[ "$name" == *.jpg ]]; then
    content_type=image/jpeg
  else
    content_type=image/png
  fi

  target_exists="$(az storage blob exists \
    --account-name "$storage_account" --auth-mode key --container-name static \
    --name "$name" --query exists -o tsv)"
  [[ "$target_exists" != true ]] || continue

  az storage blob download \
    --account-name "$storage_account" --auth-mode key --container-name public \
    --name "$name" --file "$asset_dir/$name" --only-show-errors -o none
  az storage blob upload \
    --account-name "$storage_account" --auth-mode key --container-name static \
    --name "$name" --file "$asset_dir/$name" --content-type "$content_type" \
    --only-show-errors -o none
done < "$asset_dir/branding-list"
