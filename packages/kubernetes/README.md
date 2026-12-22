# Kubernetes

Registers clusters, nodes, namespaces and workloads through an
[Atlas agent](https://github.com/atlas-cmdb/agent), and shows which nodes each workload runs on.

- **You need:** a bearer credential with the token of a service account that may only `list`:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: atlas-discovery }
rules:
  - apiGroups: [""]
    resources: [nodes, namespaces, pods]
    verbs: [list]
  - apiGroups: [apps]
    resources: [deployments, statefulsets, daemonsets]
    verbs: [list]
  - apiGroups: [batch]
    resources: [cronjobs]
    verbs: [list]
```

- **Job:** `@hourly`. Pods are not registered: they come and go, workloads stay.
- **Relations:** workload *part of* namespace *part of* cluster, and `kubernetes.runs_on` its nodes. Several nodes
  form a redundancy group: a workload goes down when none of its nodes is left.
- Nodes carry `system_uuid`, as the Hypervisors extension does: with that field in the identification rules, a node
  and its virtual machine become one asset.

## What it does with your assets

- An asset that is already in Atlas is matched by the identification rules of its category, before a new one
  is made. Give the category a text field `system_uuid` for nodes and
  add them to its identification rules; without them the run log says so.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Kubernetes details** in the settings of a category to keep the extra fields there.
