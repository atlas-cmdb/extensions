# Atlas CMDB extensions

The official extensions for [Atlas CMDB](https://atlas-cmdb.com), a solution by
[ProjectSource V.o.F.](https://projectsource.nl), built with the
[extension SDK](https://github.com/atlas-cmdb/extension-sdk).

| Extension | What it adds to Atlas | Needs an [agent](https://github.com/atlas-cmdb/agent) |
| --------- | --------------------- | :---: |
| [`ip-address`](packages/ip-address) | **IP Address Management**: a subnet overview of the assets in a chosen subnet category, with a dashboard widget | |
| [`network-scan`](packages/network-scan) | **Network Scan**: pings IPv4 or IPv6 ranges and shows reachability and latency per address, matched to your assets | ✓ |
| [`redfish`](packages/redfish) | **Redfish**: discovers the physical systems behind Redfish-compatible BMCs and shows live power, health and thermal readings | ✓ |
| [`zammad`](packages/zammad) | **Zammad**: live tickets in Atlas, the tickets of every asset, ticket links managed from both sides, calendar events and MCP tools | optional |

Each package's README describes its settings, scopes and pages.

## Install

All four are listed in the official registry at
[registry.atlas-cmdb.com](https://registry.atlas-cmdb.com/index.json). In Atlas, an instance
administrator makes an extension available, and an organisation installs it from the store and
approves the scopes it asks for. Extensions that reach your network do so through the
[Atlas agent](https://github.com/atlas-cmdb/agent) in that network; Atlas never connects into it.

## How a release is built

Each package is a signed `.atlasx` (manifest, UI bundle, assets, signature) plus an OCI image for
its server part, pinned by digest in the manifest. CI builds a release on every
`<package>-v<version>` tag: the image goes to `ghcr.io/atlas-cmdb/<package>` and the signed
`.atlasx` to the GitHub release. The registry's hourly sync then opens a pull request that adds the
version to the index.

## Development

The packages build against the [SDK](https://github.com/atlas-cmdb/extension-sdk) source (also on npm
as `@atlas-cmdb/extension-sdk`), so check it out next to this repository:

```sh
git clone https://github.com/atlas-cmdb/extension-sdk ../extension-sdk
(cd ../extension-sdk && npm install && npm run build)
npm install
npm test
```

Run a package's server against a local Atlas with `npm run dev -w packages/<name>` and set
`SECRET_EXTENSION_RUNTIME=dev` and `SECRET_EXTENSION_DEV_ENDPOINTS={"<id>":"http://localhost:4100"}`
in Atlas.

## Licence

[MIT](LICENSE), © ProjectSource V.o.F.
