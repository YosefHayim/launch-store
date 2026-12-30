// The signing pieces of the Apple Developer account: certificates, provisioning profiles,
// and the test devices that development and ad hoc profiles install on.

import { listAllAppleResources, type AppleRequestClient } from '#src/apple/connection/client';
import {
  pickAttribute,
  pickCreatedResource,
  pickResources,
  type AppleResource,
} from '#src/apple/connection/documents';

/** The most certificates, profiles, or devices Apple returns in one page. */
const SIGNING_PAGE_SIZE = 200;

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

interface ProvisioningProfileRequest {
  name: string;
  bundleIdId: string;
  certificateId: string;
}

/** A certificate or profile Apple just made, with its file as base64 text. */
interface CreatedSigningFile {
  id: string;
  content: string;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-bundleids
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-bundleids
 */
export async function findOrCreateBundleId(
  client: AppleRequestClient,
  identifier: string,
  name: string,
): Promise<string> {
  const path = `/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=1`;
  const bundleIdsDocument = await client.request('GET', path);
  // The query asks for one bundle ID, so the first resource is the existing match.
  const existingBundleId = pickResources(bundleIdsDocument)[0];

  if (existingBundleId != null) {
    return existingBundleId.id;
  }

  const createdBundleId = await client.request('POST', '/bundleIds', {
    data: {
      type: 'bundleIds',
      attributes: { name, identifier, platform: 'IOS' },
    },
  });

  return pickCreatedResource(createdBundleId).id;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates */
export async function createCertificate(
  client: AppleRequestClient,
  certificateSigningRequest: string,
): Promise<CreatedSigningFile> {
  const createdCertificate = await client.request('POST', '/certificates', {
    data: {
      type: 'certificates',
      attributes: { certificateType: 'IOS_DISTRIBUTION', csrContent: certificateSigningRequest },
    },
  });
  const certificate = pickCreatedResource(createdCertificate);
  const encodedCertificate = pickAttribute(certificate, 'certificateContent');

  if (encodedCertificate == null) {
    throw new Error('App Store Connect created a certificate without certificateContent.');
  }

  return { id: certificate.id, content: encodedCertificate };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles */
export async function createProfile(
  client: AppleRequestClient,
  profileRequest: ProvisioningProfileRequest,
): Promise<CreatedSigningFile> {
  const createdProfile = await client.request('POST', '/profiles', {
    data: {
      type: 'profiles',
      attributes: { name: profileRequest.name, profileType: 'IOS_APP_STORE' },
      relationships: {
        bundleId: { data: { type: 'bundleIds', id: profileRequest.bundleIdId } },
        certificates: {
          data: [{ type: 'certificates', id: profileRequest.certificateId }],
        },
      },
    },
  });
  const profile = pickCreatedResource(createdProfile);
  const encodedProfile = pickAttribute(profile, 'profileContent');

  if (encodedProfile == null) {
    throw new Error('App Store Connect created a profile without profileContent.');
  }

  return { id: profile.id, content: encodedProfile };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates */
export async function listSigningCertificates(
  client: AppleRequestClient,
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
  client: AppleRequestClient,
  certificateId: string,
): Promise<void> {
  await client.request('DELETE', `/certificates/${encodeURIComponent(certificateId)}`);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-profiles */
export async function listProvisioningProfiles(
  client: AppleRequestClient,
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
  client: AppleRequestClient,
  profileId: string,
): Promise<void> {
  await client.request('DELETE', `/profiles/${encodeURIComponent(profileId)}`);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-devices */
export async function listDevices(client: AppleRequestClient): Promise<RegisteredDevice[]> {
  const devices = await listAllAppleResources(client, `/devices?limit=${SIGNING_PAGE_SIZE}`);

  return devices.map(pickRegisteredDevice);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-devices */
export async function registerDevice(
  client: AppleRequestClient,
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
export async function disableDevice(client: AppleRequestClient, deviceId: string): Promise<void> {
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
