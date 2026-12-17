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
identity="$scope/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${group}xumai"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
az resource list -g "$group" --resource-type Microsoft.Logic/workflows --query '[].name' -o tsv > "$work/names"

digest() { jq -cS . "$1" | sha256sum | cut -d' ' -f1; }
resource() { echo "$scope/providers/Microsoft.Logic/workflows/${group}xla-$1"; }
read_workflow() {
  az rest --method get --url "$(resource "$1")?api-version=2019-05-01" > "$work/resource"
  # Ignore only the empty placeholder the Consumption designer adds on save.
  # Never discard a connection, a custom default or a deployment binding.
  jq -e '
    def empty_connections($field):
      if has("$connections") then
        .["$connections"] as $c
        | if ($c[$field] == {} and (($c.type // "Object") | ascii_downcase) == "object"
              and (($c | keys) - ["type", $field] | length) == 0)
          then del(.["$connections"])
          else error("Review connections " + $field + " (fields: " + ($c | keys | join(",")) + ", payload type: " + ($c[$field] | type) + ")") end
      else . end;
    .properties.definition.parameters |= empty_connections("defaultValue")
    | .properties.parameters |= empty_connections("value")
  ' "$work/resource" > "$work/portable"
  mv "$work/portable" "$work/resource"
  # Azure adds the computed schedule on read. Keep the authored recurrence.
  # The designer can save the selected identity as a literal ARM ID.
  jq -e --arg identity "$identity" '
    .properties.definition | objects | del(.triggers[].evaluatedRecurrence)
    | walk(if type == "object" and .type == "ManagedServiceIdentity" and
        ((.identity // "" | ascii_downcase) == ($identity | ascii_downcase))
      then .identity = "@parameters(\u0027identity_id\u0027)" else . end)
    # Keep credentials out of source even if pasted into the designer.
    | if any(.. | objects | .["http_bot-key"]? | objects;
        .inputs.method == "GET" and
        (.inputs.uri | split("?")[0]) == "https://@{parameters(\u0027key_vault\u0027)}.vault.azure.net/secrets/intra-club-bot-key")
      then walk(if type == "object" and
          .["http_system-backup"].inputs.uri == "@{parameters(\u0027api_url\u0027)}/system/backup" and
          (.["http_system-backup"].inputs.body.signature | type == "string" and (contains("@") | not))
        then .["http_system-backup"].inputs.body.signature = "@body(\u0027http_bot-key\u0027)?[\u0027value\u0027]"
        else . end)
      else . end
  ' "$work/resource" > "$work/$1.json"
}
bindings_match() {
  # Only environment bindings managed by Bicep can be promoted. Never export values.
  jq -e --arg id "$identity" --arg group "$group" '
    .identity.type == "UserAssigned" and
    (.identity.userAssignedIdentities | keys | map(ascii_downcase)) == [($id | ascii_downcase)] and
    (.properties.parameters | map_values(.value) | .identity_id |= ascii_downcase) == {
      api_url: ("https://" + $group + "xfa.azurewebsites.net/api"),
      storage_account: ($group + "xsa"),
      key_vault: ($group + "xkv"),
      identity_id: ($id | ascii_downcase),
      bot_id: "bot_0000-00-00_00-00-00_bootstrap00b"
    }
  ' "$work/resource" >/dev/null
}
hashes='{}'
for kind in batch event; do
  file="bot/$kind.json"
  local_hash=$(digest "$file")
  if grep -Fxiq "${group}xla-$kind" "$work/names"; then
    read_workflow "$kind"
    live_hash=$(digest "$work/$kind.json")
    base=$(jq -r '.tags.botDefinitionHash // ""' "$work/resource")
    if [[ "$1" == import ]]; then
      [[ "$local_hash" == "$base" || "$local_hash" == "$live_hash" ]] || fail "Pending repo edits in $file. Resolve before importing."
      bindings_match || fail "Review identity or parameter bindings for $kind"
      [[ "$live_hash" != "$base" ]] || continue
      jq -e --slurpfile repo "$file" '.parameters == $repo[0].parameters' "$work/$kind.json" >/dev/null ||
        fail "Declare parameter changes in Bicep and Git before importing $file"
      if grep -Fiq "$scope/" "$work/$kind.json"; then
        fail "Replace hardcoded Azure resource IDs with parameters in $file"
      fi
      if grep -Eiq 'https?://[^" ]*[?&](sig|code|key)=|AccountKey=|SharedAccessSignature=|"(password|authorization|secret|x-api-key|apiKey|token)"[[:space:]]*:' "$work/$kind.json"; then
        fail "Review potential credentials in $file before importing"
      fi
      # Bot signatures must be runtime expressions, never literal keys.
      jq -e 'all(.. | objects | select(has("signature")); .signature |
        type == "string" and test("^@[{]?(body|outputs|variables|parameters)\\("; "i"))' "$work/$kind.json" >/dev/null ||
        {
          jq -c '.. | objects | select(.type == "Http") | {get:(.inputs.method=="GET"),key:(.inputs.uri|contains("intra-club-bot-key")),backup:(.inputs.uri|contains("/system/backup")),signature:(.inputs.body.signature!=null)}' "$work/$kind.json"
          jq -c 'paths | select(.[-1]=="signature") | map(if type=="string" and test("^[a-zA-Z_-]{1,32}$") then . else "..." end)' "$work/$kind.json"
          fail "Use a runtime expression for the bot signature in $file"
        }
      cp "$work/$kind.json" "$file"
      local_hash=$live_hash
    else
      if [[ "$local_hash" == "$live_hash" && "$local_hash" == "$base" ]] && bindings_match; then continue; fi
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
else
  # Redeploying also refreshes the callback secret after a signing key rotation.
  az deployment group create -g "$group" --name bot --template-file infra/bot.bicep \
    --parameters hashes="$hashes" -o none
fi

for kind in batch event; do
  read_workflow "$kind"
  jq -e '.properties.state == "Enabled" and .properties.provisioningState == "Succeeded"' "$work/resource" >/dev/null || fail "$kind is not ready"
  [[ "$(digest "bot/$kind.json")" == "$(digest "$work/$kind.json")" ]] || fail "$kind definition differs from the repository"
  bindings_match || fail "Unexpected identity or parameters for $kind"
  jq -e --slurpfile repo "bot/$kind.json" '.parameters == $repo[0].parameters' "$work/$kind.json" >/dev/null ||
    fail "Unexpected parameter declarations for $kind"
  echo "${group}xla-$kind enabled with ${group}xumai and all five parameters verified"
done
