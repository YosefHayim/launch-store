// The signing pieces of the Apple Developer account: certificates, provisioning profiles,
// and the test devices that development and ad hoc profiles install on.

import { listAllAppleResources, type AppleReleaseClient } from '#src/apple/client';
import { pickAttribute, pickCreatedResource, type AppleResource } from '#src/apple/documents';

/** The most certificates, profiles, or devices Apple returns in one page. */
const SIGNING_PAGE_SIZE = 200;

type SigningCredentialsClient = Pick<AppleReleaseClient, 'request'>;

export interface SigningCertificate {
  id: string;
  displayName: string | null;
  /** Such as DISTRIBUTION or IOS_DISTRIBUTION. */
  certificateType: string | null;
  serialNumber: string | null;
  expirationDate: string | null;
}

export interface ProvisioningProfile {
  id: string;
  name: string | null;
  /** Such as IOS_APP_STORE or IOS_APP_DEVELOPMENT. */
  profileType: string | null;
  /** ACTIVE or INVALID. */
  profileState: string | null;
  expirationDate: string | null;
}

export interface RegisteredDevice {
  id: string;
  name: string | null;
  udid: string | null;
  /** Such as IPHONE or IPAD. */
  deviceClass: string | null;
  /** ENABLED or DISABLED. */
  status: string | null;
}

export interface DeviceRegistration {
  name: string;
  udid: string;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates */
export async function listSigningCertificates(
  client: SigningCredentialsClient,
): Promise<SigningCertificate[]> {
  // The fields list leaves out certificateContent, which is the whole certificate file.
  const certificates = await listAllAppleResources(
    client,
    `/certificates?limit=${SIGNING_PAGE_SIZE}&fields[certificates]=displayName,certificateType,serialNumber,expirationDate`,
  );

  return certificates.map(function pickSigningCertificate(certificate) {
    return {
      id: certificate.id,
      displayName: pickAttribute(certificate, 'displayName'),
      certificateType: pickAttribute(certificate, 'certificateType'),
      serialNumber: pickAttribute(certificate, 'serialNumber'),
      expirationDate: pickAttribute(certificate, 'expirationDate'),
    };
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/delete-v1-certificates-_id_ */
export async function revokeSigningCertificate(
  client: SigningCredentialsClient,
  certificateId: string,
): Promise<void> {
  await client.request('DELETE', `/certificates/${encodeURIComponent(certificateId)}`);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-profiles */
export async function listProvisioningProfiles(
  client: SigningCredentialsClient,
): Promise<ProvisioningProfile[]> {
  // The fields list leaves out profileContent, which is the whole profile file.
  const profiles = await listAllAppleResources(
    client,
    `/profiles?limit=${SIGNING_PAGE_SIZE}&fields[profiles]=name,profileType,profileState,expirationDate`,
  );

  return profiles.map(function pickProvisioningProfile(profile) {
    return {
      id: profile.id,
      name: pickAttribute(profile, 'name'),
      profileType: pickAttribute(profile, 'profileType'),
      profileState: pickAttribute(profile, 'profileState'),
      expirationDate: pickAttribute(profile, 'expirationDate'),
    };
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/delete-v1-profiles-_id_ */
export async function deleteProvisioningProfile(
  client: SigningCredentialsClient,
  profileId: string,
): Promise<void> {
  await client.request('DELETE', `/profiles/${encodeURIComponent(profileId)}`);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-devices */
export async function listDevices(client: SigningCredentialsClient): Promise<RegisteredDevice[]> {
  const devices = await listAllAppleResources(client, `/devices?limit=${SIGNING_PAGE_SIZE}`);

  return devices.map(pickRegisteredDevice);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-devices */
export async function registerDevice(
  client: SigningCredentialsClient,
  deviceRegistration: DeviceRegistration,
): Promise<RegisteredDevice> {
  const createdDevice = await client.request('POST', '/devices', {
    data: {
      type: 'devices',
      attributes: {
        name: deviceRegistration.name,
        udid: deviceRegistration.udid,
        platform: 'IOS',
      },
    },
  });

  return pickRegisteredDevice(pickCreatedResource(createdDevice));
}

/**
 * Apple has no way to delete a device; a disabled device can no longer go into profiles.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-devices-_id_
 */
export async function disableDevice(
  client: SigningCredentialsClient,
  deviceId: string,
): Promise<void> {
  await client.request('PATCH', `/devices/${encodeURIComponent(deviceId)}`, {
    data: { type: 'devices', id: deviceId, attributes: { status: 'DISABLED' } },
  });
}

function pickRegisteredDevice(device: AppleResource): RegisteredDevice {
  return {
    id: device.id,
    name: pickAttribute(device, 'name'),
    udid: pickAttribute(device, 'udid'),
    deviceClass: pickAttribute(device, 'deviceClass'),
    status: pickAttribute(device, 'status'),
  };
}
