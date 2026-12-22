# Zammad

Live Zammad helpdesk tickets in Atlas CMDB: a ticket list and detail pages with the conversation,
the tickets of an asset (asset tab with a count), ticket–asset links managed from both Zammad and
Atlas, ticket events in the calendar, MCP tools, and a settings panel with a connection check and
Zammad-owner → Atlas-user mappings.

- **Scopes:** `net:setting:url`, `agent:http.request`, `agent:credentials`, `asset:read`,
  `category:read`, `member:read`, `organization:read`
- **Settings:** `url` (Zammad base URL, HTTPS), `route` (`direct` or `agent`), `token` (direct),
  `credential` and `agent-tags` (agent), `webhook-secret` (ticket-link webhooks)
- **Functions:** `tickets`, `ticket`, `asset-tickets`, `health`, `attachment`, `members-and-mappings`,
  `set-mapping`, `delete-mapping` (Manage), `link-ticket`, `unlink-ticket`, `find-assets` (Edit),
  `calendar-tickets` (calendar source), `inbound` (inbound API)
- **Storage:** `user-mappings` (one record per Zammad owner identifier)
- **Runtime:** one container per organisation (the token is a per-tenant secret; ticket lists are
  cached in memory for 30 s)

It replaces the Zammad add-on that used to be built into Atlas: uploading this package takes over
the `zammad` key, keeps organisations' enablement and copies their `url` and `token`. The ticket
pages move to `/dashboard/<org>/x/zammad/tickets[/<id>]`, and the MCP tools become
`zammad_list_tickets`, `zammad_get_ticket` and `zammad_list_asset_tickets`.

## Connecting to Zammad

- **Direct** (default): Atlas connects to the URL through its egress gateway with the API token
  (a Zammad token with `ticket.agent` access).
- **Agent**: an [Atlas agent](https://github.com/atlas-cmdb/agent) inside your network connects, for
  a Zammad Atlas cannot reach. Create a *header* credential named e.g. `zammad` with name
  `Authorization` and value `Token token=<token>`, choose it under **Agent credential**, and set
  **Agent tags** to the agents that may reach Zammad. The agent's policy must allow the Zammad
  host. An agent relays at most 512 KB per answer, so larger attachments only open in Zammad.
  Atlas runs agent jobs only for members above Viewer; Viewers see tickets on the direct route.

## The Atlas package in Zammad

With the Atlas package installed in Zammad, agents link tickets to Atlas assets in Zammad and this
extension shows and changes those links (`/api/v1/integration/atlas/…`). Without it, tickets cannot
be linked to assets: the Tickets pages work, the asset tab stays empty. (The add-on's i-doit
references are gone along with Atlas's i-doit emulation.)

In the package's settings in Zammad:

1. **Atlas base URL:** `https://<atlas>/api/v1/organizations/<organisation id>/extensions/zammad/inbound` (the settings panel shows it).
2. **Atlas token:** create an inbound token on the extension's **Configure** page in Atlas.
3. **Webhook secret:** the value of this extension's **Webhook secret** setting.

### Inbound API

Under `https://<atlas>/api/v1/organizations/<org>/extensions/zammad/inbound/`, with `Authorization: Bearer atlasi_…`:

| Request | Answer |
| --- | --- |
| `GET ping` | `{ ok: true, organization: { id, name } }` |
| `GET asset-types` | `{ types: [{ id, title }] }` (Atlas categories) |
| `GET assets?ids=a,b` (or `ids=a&ids=b`) | `{ assets: [Asset] }`, at most 100, unknown and non-UUID ids left out |
| `GET assets/search?query=&type=&limit=` | `{ assets: [Asset] }`, `limit` 1–100 (default 25), `type` a category id |
| `POST webhooks/ticket-links` | `204`; `401` unless `X-Zammad-Signature: sha256=<hex HMAC-SHA256 of the body>` |

`Asset` is `{ id, title, type: { id, title }, status, url, attributes: [{ label, value }] }`, with
`url` = `https://<atlas>/dashboard/<org>/assets/<id>` and at most 10 plain field values (never
password fields). Bad input answers 400, an unknown path 404; Atlas itself answers 401/403/429 and
502–504. The webhook body is `{ event: 'asset.linked' | 'asset.unlinked', asset_id, origin, ticket,
user, occurred_at }`; it drops the asset's cached tickets (`origin: 'api'`, Atlas' own change, is
ignored).

```sh
npm run build:server
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/atlas-cmdb/zammad:1.2.2 --push .
npm run build -- --image ghcr.io/atlas-cmdb/zammad@sha256:<digest> --key ../../../keys/datalab.key
```
