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

resource() { echo "$scope/providers/Microsoft.Logic/workflows/${group}xla"; }
read_workflow() {
  az rest --method get --url "$(resource)?api-version=2019-05-01" > "$work/resource"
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
  ' "$work/resource" > "$work/event.json"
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
if [[ "$1" == import ]]; then
  file="bot/event.json"
  read_workflow
  bindings_match || fail "Review identity or parameter bindings for event"
  jq -e --slurpfile repo "$file" '.parameters == $repo[0].parameters' "$work/event.json" >/dev/null ||
    fail "Declare parameter changes in Bicep and Git before importing $file"
  if grep -Fiq "$scope/" "$work/event.json"; then
    fail "Replace hardcoded Azure resource IDs with parameters in $file"
  fi
  if grep -Eiq 'https?://[^" ]*[?&](sig|code|key)=|AccountKey=|SharedAccessSignature=|"(password|authorization|secret|x-api-key|apiKey|token)"[[:space:]]*:' "$work/event.json"; then
    fail "Review potential credentials in $file before importing"
  fi
  # Bot signatures must be runtime expressions, never literal keys.
  jq -e 'all(.. | objects | select(has("signature")); .signature |
    type == "string" and test("^@[{]?(body|outputs|variables|parameters)\\("; "i"))' "$work/event.json" >/dev/null ||
    fail "The published event workflow has a non-expression signature. Publish the draft using a Key Vault reference."
  cp "$work/event.json" "$file"
  git add -- bot/event.json
  if ! git diff --cached --quiet; then
    git config user.name 'github-actions[bot]'
    git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
    git commit -m "Import next Logic App designer changes"
    git push origin HEAD:next
  fi
else
  # Redeploying also refreshes the callback secret after a signing key rotation.
  az deployment group create -g "$group" --name bot --template-file infra/bot.bicep -o none
fi

read_workflow
jq -e '.properties.state == "Enabled" and .properties.provisioningState == "Succeeded"' "$work/resource" >/dev/null || fail "event is not ready"
jq -e --slurpfile repo "bot/event.json" '. == $repo[0]' "$work/event.json" >/dev/null || fail "event definition differs from the repository"
bindings_match || fail "Unexpected identity or parameters for event"
echo "${group}xla enabled with ${group}xumai and all five parameters verified"
