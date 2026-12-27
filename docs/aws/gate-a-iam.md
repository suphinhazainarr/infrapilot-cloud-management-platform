# Gate A permission review

## 014I.2B private proposals

The ignored local directory `.temp/task014i2b/` contains complete, mutually
exclusive inline policy proposals with private ARNs. Keep them out of Git.
The EC2 ARN uses the assigned instance verified in 014I.1. The RDS ARN
matched both live lookups in 014I.2B. Recheck bindings before any approval.

| File | Additional access beyond regional discovery |
| --- | --- |
| read-only.json | DescribeInstanceAttribute on one tagged EC2 instance |
| 014J.1-ec2-stop.json | Same attribute read and StopInstances on that instance |
| 014J.2-ec2-start.json | StartInstances only on that instance |
| 014J.3-rds-stop.json | StopDBInstance only on the verified DB ARN |
| 014J.4-rds-start.json | StartDBInstance only on the verified DB ARN |

Only read-only.json is a candidate for InfraPilotReadOnly. The future
alternatives are for planning only. Never merge them, attach them now or
introduce writes into a shared read-only assignment. Any future execution
identity and its application binding require separate authorization.
All scoped statements require the exact ARN, both tag values and
[requested region](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-requestedregion).
The wildcard resource is confined to the two inventory actions. A policy
that omits a write does not cancel a grant from another policy.

## Statement templates

Proposal only. Do not attach these examples as a bundle. Keep the regional
[discovery policy](discovery-policy.json) for the current dashboard. It allows
both Describe inventory calls, which can enumerate regional metadata before
application filtering. The following are **individual** additional statements.
Substitute the verified account, instance ID and current DB identifier privately.
No wildcards in target ARNs. Reject any unresolved placeholders.

For EC2 stop-protection verification, the reviewer can consider this read
statement on its own. [EC2 authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonec2.html)
supports an instance ARN and tag conditions for DescribeInstanceAttribute.
It does not list an attribute-name condition for this action. This grants
access to other instance attributes too. Review user-data exposure before
approval. The application requests only disableApiStop.

For any future approved stage, add only the single matching write statement
to a policy with Version 2012-10-17 and Statement as an array. Retain the
attribute read for EC2 Stop. Remove the stage grant at exit through the IAM
owner. No Reboot, termination, deletion, tag writes, snapshot creation or
protection changes. The RDS [authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonrds.html)
supports the DB ARN and resource tags. Match DbiResourceId independently
since the ARN contains the current DB name.

### CheckStopProtection

```json
{
  "Sid": "CheckStopProtection",
  "Effect": "Allow",
  "Action": "ec2:DescribeInstanceAttribute",
  "Resource": "arn:aws:ec2:us-west-2:<account>:instance/<instance-id>",
  "Condition": {
    "StringEquals": {
      "aws:RequestedRegion": "us-west-2",
      "aws:ResourceTag/ManagedBy": "InfraPilot",
      "aws:ResourceTag/Environment": "Development"
    }
  }
}
```

### J1

```json
{
  "Sid": "J1",
  "Effect": "Allow",
  "Action": "ec2:StopInstances",
  "Resource": "arn:aws:ec2:us-west-2:<account>:instance/<instance-id>",
  "Condition": {
    "StringEquals": {
      "aws:RequestedRegion": "us-west-2",
      "aws:ResourceTag/ManagedBy": "InfraPilot",
      "aws:ResourceTag/Environment": "Development"
    }
  }
}
```

### J2

```json
{
  "Sid": "J2",
  "Effect": "Allow",
  "Action": "ec2:StartInstances",
  "Resource": "arn:aws:ec2:us-west-2:<account>:instance/<instance-id>",
  "Condition": {
    "StringEquals": {
      "aws:RequestedRegion": "us-west-2",
      "aws:ResourceTag/ManagedBy": "InfraPilot",
      "aws:ResourceTag/Environment": "Development"
    }
  }
}
```

### J3

```json
{
  "Sid": "J3",
  "Effect": "Allow",
  "Action": "rds:StopDBInstance",
  "Resource": "arn:aws:rds:us-west-2:<account>:db:<current-name>",
  "Condition": {
    "StringEquals": {
      "aws:RequestedRegion": "us-west-2",
      "aws:ResourceTag/ManagedBy": "InfraPilot",
      "aws:ResourceTag/Environment": "Development"
    }
  }
}
```

### J4

```json
{
  "Sid": "J4",
  "Effect": "Allow",
  "Action": "rds:StartDBInstance",
  "Resource": "arn:aws:rds:us-west-2:<account>:db:<current-name>",
  "Condition": {
    "StringEquals": {
      "aws:RequestedRegion": "us-west-2",
      "aws:ResourceTag/ManagedBy": "InfraPilot",
      "aws:ResourceTag/Environment": "Development"
    }
  }
}
```

## Render one proposal privately

Gate A confirmed both inventory reads. The stop-protection read was denied.
Review CheckStopProtection alone first. Check for explicit denies and boundaries
before proposing a grant. No Start or Stop access was tested. Remove any
existing ec2:RebootInstances and rds:RebootDBInstance grants while unsupported.

From the repository root, use the privately verified Gate A variables
`$account`, `$ec2` and `$name`. This PowerShell block only builds a local
review object. It neither prints identifiers nor contacts AWS. Select a J
statement only for a separately approved future policy review. The output
includes the existing discovery baseline once. Avoid duplicating its grants.

~~~powershell
$review = 'CheckStopProtection'
if ($review -cnotin @('CheckStopProtection','J1','J2','J3','J4')) { throw 'Invalid stage' }
if ($account -notmatch '^\d{12}$' -or $ec2 -cnotmatch '^i-([a-f0-9]{8}|[a-f0-9]{17})$' -or $name -cnotmatch '^[a-z][a-z0-9-]{0,62}$') { throw 'Verify inputs' }
$proposal = Get-Content -Raw docs/aws/discovery-policy.json | ConvertFrom-Json
$source = Get-Content -Raw docs/aws/gate-a-iam.md
$selected = if ($review -ceq 'J1') { @('CheckStopProtection','J1') } else { @($review) }
foreach ($sid in $selected) {
    $entry = [regex]::Match($source, '(?s)### '+$sid+'\s+```json\s*(.*?)```')
    if (!$entry.Success) { throw 'Missing statement' }
    $statement = $entry.Groups[1].Value | ConvertFrom-Json
    $statement.Resource = $statement.Resource.Replace('<account>',$account).Replace('<instance-id>',$ec2).Replace('<current-name>',$name)
    if ($statement.Resource -match '[<>*?]' -or $statement.Sid -cne $sid) { throw 'Invalid scope' }
    $proposal.Statement += $statement
}
$privatePolicyJson = $proposal | ConvertTo-Json -Depth 10
~~~

## Owner console procedure if role inspection is denied

1. With existing administrative read access in the organization management or
   delegated administrator account, open IAM Identity Center in its home region.
   Under Multi-account permissions → AWS accounts select the approved account.
   Verify the assigned user or group and permission set match the local SSO profile.
2. Under Multi-account permissions → Permission sets choose InfraPilotReadOnly. Inspect
   Permissions, including the inline JSON, AWS managed policies, customer
   managed policy references and permissions boundary. Check the Accounts
   tab for every provisioned account and review every affected assignment.
   Stop if this would expand access outside the approved scope.
3. In the target account open IAM → Roles. Select the exact AWSReservedSSO role
   from the verified STS ARN, excluding the session name. Check its role ID,
   Permissions tab, inline policies, every attached policy's default version
   and boundary. Resolve customer managed references by name and path here.
   Never edit the provisioned role directly.
4. In AWS Organizations → AWS accounts inspect the account and each parent OU
   and root under Policies → Service control policies. Have the owner assess
   applicable explicit denies, session restrictions and inherited allows.
   Check for AdministratorAccess, PowerUserAccess, wildcard actions or writes,
   unrelated service access, both Reboot actions and destructive permissions.
   Removing an action from one allow statement cannot revoke another grant.
5. Compare effective access to the discovery baseline and only the approved
   statement above. Record sanitized allow, deny and unknown outcomes for
   each action privately. Stop if any layer cannot be verified. Do not grant
   extra inspection rights to the application or run mutation probes.

## Correction steps for the owner only after separate approval

1. Save the current permission-set JSON privately for rollback. Compare
   read-only.json with the existing inline policy. Preserve existing denies
   and restrictions. Stop if an SCP, boundary or explicit deny blocks access,
   or if another attachment already grants the requested read. Investigate
   the cause before changing anything. Review potential access to user data.
2. After approval of the exact diff and affected assignments, open IAM
   Identity Center → Multi-account permissions → Permission sets →
   InfraPilotReadOnly → Permissions → Inline policy → Edit (or add the inline
   policy if absent). Review the resulting single JSON document, validate it
   and resolve findings. Do not overwrite unrelated safeguards.
3. Only under that approval choose Save changes. Check provisioning status.
   If an update is required, open AWS accounts → target account → Permission
   sets, select InfraPilotReadOnly, choose Update and confirm Update on
   the Update permissions page. Verify the approved account is current.
4. Check the provisioned role again. Under separate read approval, renew
   the named session if needed, repeat STS and only the exact EC2
   disableApiStop read in Gate A. Require a matching ID and explicit false.
   On denial, ambiguity or true, stop. Never change protection or probe a
   mutation. If the grant exceeded scope, have the owner restore the reviewed
   baseline under rollback approval and verify provisioning again.

AWS references cover [permission-set updates](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtoviewandchangepermissionset.html),
[managed policies and boundaries](https://docs.aws.amazon.com/singlesignon/latest/userguide/permissionsetcustom.html)
and [Organizations policy inspection](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_info-operations.html).
