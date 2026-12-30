import {
  disableDevice,
  listDevices,
  registerDevice,
  type RegisteredDevice,
} from '#src/apple/signing-credentials';
import { confirmChange } from '#src/confirm-change';
import type { CommandReport } from '#src/cli/command-report';
import type { CredentialsCommandRequest, CredentialsTask } from '#src/cli/credentials/task';
import { getAppleClient, joinKnownParts } from '#src/cli/credentials/signing';

export async function runDevicesTask(
  credentialsCommand: CredentialsCommandRequest,
  devicesTask: Extract<CredentialsTask, { kind: 'devices' }>,
): Promise<CommandReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (devicesTask.action) {
    case 'list': {
      const devices = await listDevices(client);

      return {
        agentFields: { devices },
        noteTitle: `${devices.length} devices`,
        noteLines: devices.map(describeRegisteredDevice),
        closingLine: 'Read only.',
      };
    }
    case 'register': {
      const deviceRegistration = devicesTask.deviceRegistration;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Register device ${deviceRegistration.name} (${deviceRegistration.udid})?`,
      );

      const device = await registerDevice(client, deviceRegistration);

      return {
        agentFields: { device },
        noteTitle: null,
        noteLines: [],
        closingLine: `Registered ${describeRegisteredDevice(device)}.`,
      };
    }
    case 'disable': {
      const deviceId = devicesTask.deviceId;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Disable device ${deviceId}? Apple has no way to delete a device.`,
      );
      await disableDevice(client, deviceId);

      return {
        agentFields: { disabledDeviceId: deviceId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Disabled device ${deviceId}.`,
      };
    }
  }
}

function describeRegisteredDevice(device: RegisteredDevice): string {
  return joinKnownParts([device.name, device.deviceClass, device.udid, device.status, device.id]);
}
