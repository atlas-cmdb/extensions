# AWS

Registers EC2 instances, RDS databases, load balancers and VPCs of an AWS account.

- **You need:** the access key of an IAM user that may only read:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["sts:GetCallerIdentity", "ec2:DescribeInstances", "ec2:DescribeVpcs", "rds:DescribeDBInstances", "elasticloadbalancing:DescribeLoadBalancers"],
    "Resource": "*"
  }]
}
```

- **Settings:** the regions to read. Atlas only lets an extension reach the hosts in its manifest, so other regions
  need a new version of this package.
- **Job:** `@hourly`. When one region can't be read, the run fails and nothing changes.
- Application, network and gateway load balancers are read; classic ones are not.

## What it does with your assets

- Resources are recognised by their ID in the cloud, so a rename keeps the same asset. A server that is already in
  Atlas under another source is not recognised: merge the two under Duplicates.
- Values, states and relations are only sent when they changed. A state you set yourself, such as Maintenance,
  stays until the source reports another one.
- What disappears from the source becomes Inactive, never deleted, and its relations are removed. When a source
  can only be read in part, nothing is marked as gone.
- Switch on **Cloud details** in the settings of a category to keep the extra fields there.
