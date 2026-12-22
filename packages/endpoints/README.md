# Endpoints and software

Registers laptops, desktops and servers with the software on them, from Microsoft Intune, osquery or both. The page
**Software** answers who has a product, in which version.

**Licensed software** lists the names to keep on each endpoint. Use the same name under *Installed software* of a
licence in the Asset Management extension and it counts where the product is installed.

## Microsoft Intune

Create an app registration with the application permission `DeviceManagementManagedDevices.Read.All` (with admin
consent) and fill in the tenant ID, client ID and secret. The list of installed apps comes from the beta version of
Microsoft Graph, which Microsoft can change.

## osquery

Create a token under **Inbound API** in the settings of this extension, and let every endpoint send its report once
a day, here for Debian and Ubuntu:

```sh
q() { osqueryi --json "$1"; }
printf '{"system_info":%s,"os_version":%s,"interface_details":%s,"software":%s}' \
  "$(q 'select uuid, computer_name, hostname, hardware_serial, hardware_vendor, hardware_model from system_info')" \
  "$(q 'select name, version from os_version')" \
  "$(q "select mac from interface_details where mac != '00:00:00:00:00:00'")" \
  "$(q 'select name, version, status from deb_packages')" |
curl --fail --silent --show-error --data-binary @- \
  -H "Authorization: Bearer $ATLAS_INBOUND_TOKEN" -H 'Content-Type: application/json' \
  "https://atlas.example.net/api/v1/organizations/<organisation>/extensions/endpoints/inbound/osquery"
```

Use `rpm_packages` (`name, version`) on Red Hat, `programs` (`name, version`) on Windows and `apps`
(`bundle_name, bundle_short_version`) on macOS. A report is at most 1 MB. Endpoints appear in Atlas with the next
run of the job (`@daily`, or **Run now**), and count as gone after 30 days without a report.

## What it does with your assets

- An asset that is already in Atlas is matched by the identification rules of its category, before a new one
  is made. Give the category text fields `serial_number` and `mac_address` and
  add them to its identification rules; without them the run log says so.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Endpoint details** in the settings of a category to keep the extra fields there.
