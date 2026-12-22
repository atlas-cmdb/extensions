# Redfish

BMC discovery and live readings for Atlas CMDB: an Atlas agent in your network discovers the
systems behind Redfish-compatible BMCs, you link them to assets, and their power state, health,
power draw and hottest temperature show on the asset page, in DCIM and in a Redfish asset tab.

- **Scopes:** `agent:redfish.get`, `agent:credentials`, `asset:read`, `assets:reconcile`
- **Settings:** `credential` (an organisation agent credential of kind basic, the BMC login),
  `agent-tags` (use an agent with these tags), optional `reconcile-category`
- **Collections:** `endpoints`, `systems` (indexed by `endpoint` and `asset_id`)
- **Functions:** `systems` (the page's `load`), `add-endpoint`, `discovery-status`,
  `remove-endpoint` (Managers), `search-assets`, `link`, `unlink` (Editors), `system-for-asset`
  (the asset tab), `metrics` (`contributes.metrics`)
- **Shared with other extensions** (Atlas extension API 1.7): `systems` and `system-for-asset`
  (`{ "asset_id": "…" }`), both read-only. Name `redfish` in `dependencies` or
  `optionalDependencies`, ask for `extensions:call:redfish`, then
  `ctx.extensions.call('redfish', 'system-for-asset', { asset_id })`
- **Job:** `discover` (`@daily`) re-discovers the systems of every endpoint

Adding an endpoint runs discovery at once and refuses a BMC the agent could not read or that has
no systems. When the agent needs longer than 10 s, the endpoint is kept with its job and the
page polls `discovery-status` until the systems are saved (or the endpoint is refused).

Select a destination category to match or create assets and link discovered systems
automatically. Define a text field with key `serial_number` and include it in the category's
identification rules to match existing hardware by serial. The default rules already include
that key. The first successful match also establishes a source identity based on the configured
BMC and system path, so later discoveries recognise the same system. Manually linked and manually
unlinked systems keep that choice and are excluded from automatic reconciliation.

Readings come from one ephemeral `redfish.get` job per endpoint, cached for 30 s per organisation
and endpoint and shared by everyone looking, so BMCs and agents do not notice how many people
have an asset open. A BMC that does not answer reads `unreachable`, one without a usable agent
`no agent` (status `unknown`). Viewers cannot start agent jobs and see cached readings only.

It replaces the Redfish add-on that used to be built into Atlas.

```sh
npm run build:server
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/atlas-cmdb/redfish:1.2.0 --push .
npm run build -- --image ghcr.io/atlas-cmdb/redfish@sha256:<digest> --key ../../../keys/datalab.key
```
