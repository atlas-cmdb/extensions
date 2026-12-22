# Hypervisors

Registers clusters, hosts and virtual machines of Proxmox VE and VMware vSphere through an
[Atlas agent](https://github.com/atlas-cmdb/agent), and follows a machine when it moves to another host.

- **Proxmox:** one address per cluster. Create an API token and give **both the user and the token** the role
  `PVEAuditor` on `/`: Proxmox leaves out guests the token may not see, without an error. The credential is of kind
  header, name `Authorization`, value `PVEAPIToken=user@realm!token=secret`.
- **vSphere:** vCenter 7.0 U2 or later, with a basic credential of a user with the Read-only role.
- **Job:** `@hourly`. A machine that is switched off becomes Inactive.
- **Relations:** machine *hosted on* host, host *part of* cluster.
- Guests on a Proxmox node that is offline keep their last values.

## What it does with your assets

- An asset that is already in Atlas is matched by the identification rules of its category, before a new one
  is made. Give the category text fields `mac_address` and `system_uuid` and
  add them to its identification rules; without them the run log says so.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Virtual machine details** in the settings of a category to keep the extra fields there.
