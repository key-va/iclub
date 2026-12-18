// Deploy separately so routine infrastructure changes never replace designer edits.
param location string = resourceGroup().location

var prefix = resourceGroup().name

resource botIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: '${prefix}xumai'
}

var bindings = {
  api_url: { value: 'https://${prefix}xfa.azurewebsites.net/api' }
  storage_account: { value: '${prefix}xsa' }
  key_vault: { value: vault.name }
  identity_id: { value: botIdentity.id }
  bot_id: { value: 'bot_0000-00-00_00-00-00_bootstrap00b' }
}

var definition = loadJsonContent('../bot/event.json')

resource bot 'Microsoft.Logic/workflows@2019-05-01' = {
  name: '${prefix}xla'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${botIdentity.id}': {}
    }
  }
  properties: {
    state: 'Enabled'
    definition: definition
    parameters: bindings
  }
}

// Resolve the signed callback inside ARM. Never return it as a deployment output.
resource vault 'Microsoft.KeyVault/vaults@2024-11-01' existing = {
  name: '${resourceGroup().name}xkv'
}

var triggerName = items(definition.triggers)[0].key

resource eventUrl 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = {
  parent: vault
  name: 'bot-event-url'
  properties: {
    value: listCallbackUrl(resourceId('Microsoft.Logic/workflows/triggers', bot.name, triggerName), '2016-06-01').value
  }
}
