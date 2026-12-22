# Azure

Registers virtual machines, databases, load balancers and virtual networks of the Azure subscriptions an app
registration may read, through Azure Resource Graph.

- **You need:** an app registration with a client secret and the role **Reader** on the subscriptions.
- **Job:** `@hourly`. Subscriptions without the role are not seen, and what was in them becomes Inactive.

## What it does with your assets

- Resources are recognised by their ID in the cloud, so a rename keeps the same asset. A server that is already in
  Atlas under another source is not recognised: merge the two under Duplicates.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Cloud details** in the settings of a category to keep the extra fields there.
