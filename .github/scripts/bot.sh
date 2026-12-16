#!/usr/bin/env bash
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }
case "$1:$GITHUB_REF" in
  import:refs/heads/main|import:refs/heads/next) branch=next ;;
  deploy:refs/heads/main|deploy:refs/heads/next) branch=$GITHUB_REF_NAME ;;
  *) fail "Unsupported bot action or branch" ;;
esac
group=$(jq -er --arg b "$branch" '.environments[$b].resource_group | strings | select(test("^[a-z0-9]+$"))' config.json)
[[ ( "$branch" == next && "$group" == next ) || ( "$branch" == main && "$group" != next ) ]] || fail "Unexpected deployment target"
scope=$(az group show -n "$group" --query id -o tsv)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
az resource list -g "$group" --resource-type Microsoft.Logic/workflows --query '[].name' -o tsv > "$work/names"

digest() { jq -cS . "$1" | sha256sum | cut -d' ' -f1; }
resource() { echo "$scope/providers/Microsoft.Logic/workflows/${group}xla-$1"; }
read_workflow() {
  az rest --method get --url "$(resource "$1")?api-version=2019-05-01" > "$work/resource"
  jq -e '.properties.definition | objects' "$work/resource" > "$work/$1.json"
  jq -r --slurpfile repo "bot/$1.json" '
    . as $live | $repo[0] as $local |
    [($live,$local) | paths(scalars)] | unique[] as $p |
    select(($live | getpath($p)) != ($local | getpath($p))) |
    "Changed field: " + ($p | join("."))' "$work/$1.json"
  echo "Azure $1 structure:"
  jq -c 'walk(if type == "string" then "..." else . end)' "$work/$1.json"
}
hashes='{}'
for kind in batch event; do read_workflow "$kind"; done
for kind in batch event; do
  file="bot/$kind.json"
  local_hash=$(digest "$file")
  if grep -Fxiq "${group}xla-$kind" "$work/names"; then
    read_workflow "$kind"
    live_hash=$(digest "$work/$kind.json")
    base=$(jq -r '.tags.botDefinitionHash // ""' "$work/resource")
    if [[ "$1" == import ]]; then
      [[ "$local_hash" == "$base" || "$local_hash" == "$live_hash" ]] || fail "Pending repo edits in $file. Resolve before importing."
      [[ "$live_hash" != "$base" ]] || continue
      # External connector bindings need Bicep support before they can be promoted.
      jq -e '(.properties.parameters // {} | length) == 0' "$work/resource" >/dev/null || fail "Parameter bindings need review in $file"
      if grep -Eiq 'https?://[^" ]*[?&](sig|code|key)=|AccountKey=|SharedAccessSignature=|"(password|authorization|secret|x-api-key|apiKey|token)"[[:space:]]*:' "$work/$kind.json"; then
        fail "Review potential credentials in $file before importing"
      fi
      cp "$work/$kind.json" "$file"
      local_hash=$live_hash
    else
      [[ "$local_hash" != "$live_hash" || "$local_hash" != "$base" ]] || continue
      [[ "$live_hash" == "$base" || "$live_hash" == "$local_hash" ]] || fail "Unimported Azure edits in $file. Resolve before deploying."
    fi
  elif [[ "$1" == import ]]; then
    fail "Missing $kind Logic App"
  fi
  hashes=$(jq -c --arg k "$kind" --arg h "$local_hash" '.[$k]=$h' <<< "$hashes")
done

if [[ "$1" == import ]]; then
  git add -- bot/batch.json bot/event.json
  if ! git diff --cached --quiet; then
    git config user.name 'github-actions[bot]'
    git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
    git commit -m "Import next Logic App designer changes"
    git push origin HEAD:next
  fi
  # Record the common version only after GitHub has accepted the commit.
  for kind in $(jq -r 'keys[]' <<< "$hashes"); do
    az tag update --resource-id "$(resource "$kind")" --operation Merge \
      --tags "botDefinitionHash=$(digest "bot/$kind.json")" -o none
  done
elif [[ "$hashes" != '{}' ]]; then
  az deployment group create -g "$group" --name bot --template-file infra/bot.bicep \
    --parameters hashes="$hashes" -o none
fi

for kind in batch event; do
  read_workflow "$kind"
  jq -e '.properties.state == "Enabled" and .properties.provisioningState == "Succeeded"' "$work/resource" >/dev/null || fail "$kind is not ready"
  [[ "$(digest "bot/$kind.json")" == "$(digest "$work/$kind.json")" ]] || fail "$kind definition differs from the repository"
  echo "${group}xla-$kind enabled and verified"
done
