# IP Address Management

Subnet overview for Atlas CMDB: lists the assets of one category (your subnets) with their most
common fields, a dashboard widget with the count, and a settings panel.

- **Scopes:** `category:read`, `asset:read`
- **Setting:** `subnet-category` (the category whose assets are the subnets)
- **Functions:** `subnets` (also the page's `load`), `summary`

It replaces the IPAM add-on that used to be built into Atlas: uploading this package takes over
the `ip-address` key, keeps organisations' enablement and copies their subnet category.

```sh
npm run build:server
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/atlas-cmdb/ip-address:1.1.2 --push .
npm run build -- --image ghcr.io/atlas-cmdb/ip-address@sha256:<digest> --key ../../../keys/datalab.key
```
