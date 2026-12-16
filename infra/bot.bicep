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
