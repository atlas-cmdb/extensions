# Network Scan

Discovers reachable devices for Atlas CMDB: pings the configured IPv4 or IPv6 subnets from an
[Atlas agent](https://github.com/atlas-cmdb/agent) inside the network (`net.ping`), stores
reachability and latency per address, and shows them on a page with the asset that has the
address, plus a dashboard widget with online/total and the last scan.

- **Scopes:** `agent:net.ping`, `asset:read`, `assets:reconcile`
- **Settings:** `subnets` (addresses or CIDRs, required), `agent-tags` (only agents with these
  tags), `count` (packets per host, 1–10, default 3), `timeout` (ms per packet, 100–30000,
  default 1000), optional `reconcile-category` and `reconcile-site`
- **Job:** `scan` ("Scan subnets", `@every 1h`): one agent job per subnet. A subnet the agents
  refuse or that fails is logged and skipped; the run fails only when no subnet could be scanned.
- **Storage:** `pings`, one record per address (key: the IP), in the add-on's `ping_stat` shape
  plus `last_seen`. A subnet's results are written in bulk, 500 per request (1.1.0, Atlas with
  `atlasApi` 1.5); 1.0.0 wrote one request per address and hit the API's write rate limit on a /24.
- **Functions:** `results` (also the page's `load`; `{ assets: false }` skips the asset match),
  `summary`

Each subnet must be allowed by the agent's policy (`allow_cidrs`, and at most
`max_hosts_per_job` addresses, 1024 by default). The agent gets
`(addresses / 64 + 1) × count × timeout + 60 s` per subnet, at most an hour.

Without a destination category, the results page matches assets whose name or a top-level data
value is the address (`10.0.0.5` or `10.0.0.5/24`). The page reads up to 2000 addresses and
2000 assets.

To match and create assets through Atlas reconciliation, select a destination category and enter
a stable network site. Use agent tags to restrict the scan to that same site. Define text fields
`network_site` and `ip_address` in the category, then add a single identification rule containing
both keys to match existing assets. Use the same lower-case site name and the address format
reported by the agent in existing records. After the first match, Atlas recognises that source by
site and normalised IP. Use this for networks where an address identifies the same device across
scans. Offline results retain their last-seen time and do not refresh asset source records.

It replaces the Network Scan add-on that used to be built into Atlas.

```sh
npm run build:server
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/atlas-cmdb/network-scan:1.2.0 --push .
npm run build -- --image ghcr.io/atlas-cmdb/network-scan@sha256:<digest> --key ../../../keys/datalab.key
```
