# Bot API access

Create a secret named `intra-club-bot-key` in the Key Vault used by each environment. The infrastructure template links the API's `INTRA_CLUB_BOT_KEY` setting to that secret using the existing managed identity. For `next`, the vault is `nextxkv`. Deployment does not generate or read the key value. Keep it in the vault and bot's private configuration, not frontend code or repository files.

If the secret is added/rotated after the reference has been deployed, refresh the Function App's Key Vault references or save its configuration to fetch the latest value.

Bot requests use the same top-level field names as normal API calls, but `signature` contains the exact shared key, rather than an ECDSA signature. Do not additionally sign or Base64-encode the key. `caller_id` must be `bot_0000-00-00_00-00-00_bootstrap00b`. No `device_id` is needed. Verification does not require an existing bot entity, so initial restore works against an empty database.

## Club creation

```json
{
  "caller_id": "bot_0000-00-00_00-00-00_bootstrap00b",
  "signature": "YOUR_BOT_KEY",
  "data": {
    "name": "Example Club",
    "url": "example.intra.club",
    "background": "#B67233",
    "foreground": "#00BFFF",
    "admin_user_id": "user_0000-00-00_00-00-00_bootstrap0uz",
    "image": "BASE64_512_BY_512_JPEG"
  }
}
```

See [club-create.md](./club-create.md) for all provisioning fields.

## Restore

Upload a nightly club snapshot to the private container as `<club_id>.restore`. The file contains the same JSON array as the corresponding `<club_id>.json` snapshot. Then post this body to `/api/system/restore` over HTTPS.

```js
const body = {
  caller_id: 'bot_0000-00-00_00-00-00_bootstrap00b',
  signature: process.env.INTRA_CLUB_BOT_KEY,
  data: { club_id: 'club_0000-00-00_00-00-00_bootstrap00n' }
};
```

Restore validates the snapshot and rolls back that club’s graph, including removing its activities added after the backup. It republishes that club’s JSON and leaves the restore file in place. Existing shared users, bots, other clubs, and the Auths table are preserved. Missing shared profiles in the backup are recreated.

Run restore while writes affecting the club are paused. The restore file lease prevents simultaneous restores from that file. Table batches can commit separately, so retry a failed restore with the same file. Keep the bot key in the request credentials and outside the snapshot.

## Bot graph reads and cooling

The following POST routes require the verified bot and work without `Origin`. User device signatures are rejected.

- `entity/list` takes `data.entity_type` such as `ladder` and returns all entities of that type across clubs.
- `entity/get` takes `data.entity_id` such as `ladder_a` and returns the entity followed by its outgoing relations. A missing entity returns 404.
- `ladder/{ladder_id}/participant-active` takes `data.participant_id` (a user for singles or a pair for doubles) and `data.etag`. Copy `et` from the relation where `pk` is the ladder ID and `rk` is the participant ID. The bot decides when cooling ends. The API changes cooling to active on both links and republishes the club. On 409 read the ladder again and reassess eligibility.

Both reads query `guids` directly, including archived entities and transitional states. They never read `auths` or `ops`.

## Club context

Ladder, group, competition and league creation require a registered `Origin` for users. The verified bot can omit it by supplying an existing club in `data.club_id`. A supplied origin takes precedence and must be valid. Without an origin, team creation uses the group's club and existing league actions use the league's club. Match forfeits do not need an origin.

## Other endpoints

- Existing authenticated mutations use the shared verifier: bot callers provide the key, while human callers retain device-based ECDSA signatures. Endpoint-specific role/ownership rules still apply; the bot key does not make a bot a member/admin of every entity.
- `user/push` requires a real user/device identity to associate browser subscriptions.
- `system/about` and `system/manifest` remain public; they do not return the bot key.
- OTP, login and signup remain public entry flows.
- Missing/empty/unresolved vault references disable bot access. `SYSTEM_BOT_SECRET` is no longer accepted. Credentials are compared without logging their values.
