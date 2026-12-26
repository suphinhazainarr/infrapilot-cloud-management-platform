import type { Ec2InstanceDto } from "../../integrations/aws/ec2/ec2.types.js";
import type { RdsInstanceDto } from "../../integrations/aws/rds/rds.types.js";

export function publicEc2(instance: Ec2InstanceDto) {
  const { instanceId, name, instanceType, state, region, availabilityZone, privateIpAddress, launchTime } = instance;
  return {
    instanceId, name, instanceType, state, region, availabilityZone, privateIpAddress, launchTime,
    environment: instance.tags.Environment,
  };
}

export function publicRds(db: RdsInstanceDto) {
  const { dbInstanceIdentifier, engine, engineVersion, dbInstanceClass, status, region,
    availabilityZone, allocatedStorageGiB, multiAz, publiclyAccessible, instanceCreateTime } = db;
  return {
    dbInstanceIdentifier, engine, engineVersion, dbInstanceClass, status, region,
    availabilityZone, allocatedStorageGiB, multiAz, publiclyAccessible, instanceCreateTime,
    environment: db.tags.Environment,
  };
}
