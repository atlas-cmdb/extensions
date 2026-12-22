# Network topology

Reads switches and routers over SNMP, with their LLDP and CDP neighbours, through an
[Atlas agent](https://github.com/atlas-cmdb/agent), and draws how devices are connected. When a core switch goes
down, the impact view shows what is behind it.

- **You need:** an agent whose policy allows `snmp.walk` to the switches, and an SNMP credential with read access.
- **Settings:** the devices to read, **the core of the network first**: a connection points from the later device
  towards the earlier one, which decides the direction of impact.
- **Job:** `@daily`; use **Run now** after changing the list.
- **Relation:** `network.connected_to`, with the port on both sides. Several links to one device form a redundancy
  group: one of them has to work.
- A device that does not answer keeps what it said last time; the run log names it.

## What it does with your assets

- An asset that is already in Atlas is matched by the identification rules of its category, before a new one
  is made. Give the category text fields `serial_number` and `mac_address` and
  add them to its identification rules; without them the run log says so.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Network details** in the settings of a category to keep the extra fields there.
