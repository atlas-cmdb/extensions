# Atlas CMDB extensions

Extensions for [Atlas CMDB](https://github.com/atlas-cmdb), built with the
[extension SDK](https://github.com/atlas-cmdb/extension-sdk).

| Package | |
| ------- | --- |
| [`ip-address`](packages/ip-address) | IP Address Management: subnet overview, widget and settings |

Each package is a `.atlasx` (manifest, UI bundle, assets, signature) plus an OCI image for its
server part, pinned by digest in the manifest. Releases are built by CI on `<package>-v<version>`
tags: the image goes to `ghcr.io/atlas-cmdb/<package>`, the signed `.atlasx` to the GitHub release.

## Development

The SDK is not published to npm yet; check it out next to this repository:

```sh
git clone https://github.com/atlas-cmdb/extension-sdk ../extension-sdk
(cd ../extension-sdk && npm install && npm run build)
npm install
npm test
```

Run a package's server against a local Atlas with `npm run dev -w packages/<name>` and set
`SECRET_EXTENSION_RUNTIME=dev` and `SECRET_EXTENSION_DEV_ENDPOINTS={"<id>":"http://localhost:4100"}`
in Atlas.
