// Deploy separately so routine infrastructure changes never replace designer edits.
param location string = resourceGroup().location
param hashes object

var workflows = {
  batch: loadJsonContent('../bot/batch.json')
  event: loadJsonContent('../bot/event.json')
}

resource bots 'Microsoft.Logic/workflows@2019-05-01' = [for workflow in items(workflows): if (contains(hashes, workflow.key)) {
  name: '${resourceGroup().name}xla-${workflow.key}'
  location: location
  tags: {
    botDefinitionHash: hashes[workflow.key]
  }
  properties: {
    state: 'Enabled'
    definition: workflow.value
  }
}]

// Resolve the signed callback inside ARM. Never return it as a deployment output.
resource vault 'Microsoft.KeyVault/vaults@2024-11-01' existing = {
  name: '${resourceGroup().name}xkv'
}

var triggerName = first(items(workflows.event.triggers)).key

resource eventUrl 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = {
  parent: vault
  name: 'bot-event-url'
  properties: {
    value: listCallbackUrl(resourceId('Microsoft.Logic/workflows/triggers', '${resourceGroup().name}xla-event', triggerName), '2016-06-01').value
  }
  dependsOn: [bots]
}
