# Software components

Imports [CycloneDX](https://cyclonedx.org) SBOMs in JSON onto applications. The page **Components** answers which
applications use a library, in which version: `log4j-core` with version `2.17` also finds 2.17.1.

- **By hand:** the tab **Components** of an asset, for Editors.
- **From a pipeline:** create a token under **Inbound API** in the settings of this extension, and send the SBOM
  after every build. The last part of the address is the ID of the asset.

```sh
curl --fail --silent --show-error --data-binary @bom.json \
  -H "Authorization: Bearer $ATLAS_INBOUND_TOKEN" -H 'Content-Type: application/json' \
  "https://atlas.example.net/api/v1/organizations/<organisation>/extensions/sbom/inbound/upload/<asset>"
```

- An SBOM replaces the previous one of that asset, and is at most 1 MB.
- **MCP tool:** `find_software_component`.
- People only find applications they may see in Atlas.
