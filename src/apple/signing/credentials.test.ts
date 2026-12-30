import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient, type AppleRequestClient } from '#src/apple/connection/client';
import {
  createCertificate,
  createProfile,
  deleteProvisioningProfile,
  disableDevice,
  findOrCreateBundleId,
  listDevices,
  listProvisioningProfiles,
  listSigningCertificates,
  registerDevice,
  revokeSigningCertificate,
} from '#src/apple/signing/credentials';
import { parseDocument } from '#src/unknown-fields';

const SECOND_CERTIFICATES_PAGE =
  'https://api.appstoreconnect.apple.com/v1/certificates?cursor=page-2&limit=200';

/** One request the fake App Store Connect received: its route and the JSON it was sent. */
interface SentAppleRequest {
  route: string;
  sentDocument: unknown;
}

describe('signing credentials', function describeSigningCredentials() {
  let client: AppleClient;
  let sentRequests: SentAppleRequest[];
  let certificateFields: (string | null)[];

  beforeEach(function createAppleClient() {
    sentRequests = [];
    certificateFields = [];

    const appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;
        const hasSentDocument = init?.body != null;
        let sentDocument: unknown = null;

        if (hasSentDocument) {
          sentDocument = parseDocument(String(init?.body), 'Apple request');
        }

        sentRequests.push({ route, sentDocument });

        switch (route) {
          case 'GET /v1/certificates': {
            certificateFields.push(url.searchParams.get('fields[certificates]'));

            const isSecondPage = url.searchParams.get('cursor') == 'page-2';

            if (isSecondPage) {
              return createAppleReply({
                data: [{ type: 'certificates', id: 'cert-2', attributes: {} }],
                links: { self: SECOND_CERTIFICATES_PAGE },
              });
            }

            return createAppleReply({
              data: [
                {
                  type: 'certificates',
                  id: 'cert-1',
                  attributes: {
                    displayName: 'Demo Distribution',
                    certificateType: 'DISTRIBUTION',
                    serialNumber: 'SERIAL1',
                    expirationDate: '2027-12-07T00:00:00.000+00:00',
                  },
                },
              ],
              links: { self: '/v1/certificates', next: SECOND_CERTIFICATES_PAGE },
            });
          }
          case 'GET /v1/profiles':
            return createAppleReply({
              data: [
                {
                  type: 'profiles',
                  id: 'profile-1',
                  attributes: {
                    name: 'Demo App Store',
                    profileType: 'IOS_APP_STORE',
                    profileState: 'ACTIVE',
                    expirationDate: '2027-12-07T00:00:00.000+00:00',
                  },
                },
              ],
            });
          case 'GET /v1/devices':
            return createAppleReply({
              data: [
                {
                  type: 'devices',
                  id: 'device-1',
                  attributes: {
                    name: 'Test iPhone',
                    udid: 'UDID-1',
                    deviceClass: 'IPHONE',
                    status: 'ENABLED',
                  },
                },
              ],
            });
          case 'POST /v1/devices':
            return createAppleReply(
              {
                data: {
                  type: 'devices',
                  id: 'device-2',
                  attributes: {
                    name: 'New iPad',
                    udid: 'UDID-2',
                    deviceClass: 'IPAD',
                    status: 'ENABLED',
                  },
                },
              },
              201,
            );
          case 'PATCH /v1/devices/device-1':
            return createAppleReply({
              data: { type: 'devices', id: 'device-1', attributes: { status: 'DISABLED' } },
            });
          case 'DELETE /v1/certificates/cert-1':
          case 'DELETE /v1/profiles/profile-1':
            return new Response(null, { status: 204 });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );

    client = new AppleClient(createTestAppleCredentials(), {
      fetchImpl: appleFetch,
      maxRetries: 0,
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  it('lists certificates from every page without the certificate file', async function listsCertificates() {
    const certificates = await listSigningCertificates(client);

    assert.deepEqual(certificates, [
      {
        id: 'cert-1',
        displayName: 'Demo Distribution',
        certificateType: 'DISTRIBUTION',
        serialNumber: 'SERIAL1',
        expirationDate: '2027-12-07T00:00:00.000+00:00',
      },
      {
        id: 'cert-2',
        displayName: null,
        certificateType: null,
        serialNumber: null,
        expirationDate: null,
      },
    ]);
    assert.equal(certificateFields[0], 'displayName,certificateType,serialNumber,expirationDate');
  });

  it('revokes a certificate with a DELETE', async function revokesCertificate() {
    await revokeSigningCertificate(client, 'cert-1');

    assert.deepEqual(sentRequests, [
      { route: 'DELETE /v1/certificates/cert-1', sentDocument: null },
    ]);
  });

  it('lists and deletes provisioning profiles', async function listsAndDeletesProfiles() {
    const profiles = await listProvisioningProfiles(client);

    await deleteProvisioningProfile(client, 'profile-1');

    assert.deepEqual(profiles, [
      {
        id: 'profile-1',
        name: 'Demo App Store',
        profileType: 'IOS_APP_STORE',
        profileState: 'ACTIVE',
        expirationDate: '2027-12-07T00:00:00.000+00:00',
      },
    ]);
    assert.equal(sentRequests[1]?.route, 'DELETE /v1/profiles/profile-1');
  });

  it('lists devices', async function listsDevices() {
    const devices = await listDevices(client);

    assert.deepEqual(devices, [
      {
        id: 'device-1',
        name: 'Test iPhone',
        udid: 'UDID-1',
        deviceClass: 'IPHONE',
        status: 'ENABLED',
      },
    ]);
  });

  it('registers an iOS device and returns it', async function registersDevice() {
    const device = await registerDevice(client, { name: 'New iPad', udid: 'UDID-2' });

    assert.deepEqual(device, {
      id: 'device-2',
      name: 'New iPad',
      udid: 'UDID-2',
      deviceClass: 'IPAD',
      status: 'ENABLED',
    });
    assert.deepEqual(sentRequests[0]?.sentDocument, {
      data: {
        type: 'devices',
        attributes: { name: 'New iPad', udid: 'UDID-2', platform: 'IOS' },
      },
    });
  });

  it('disables a device, since Apple has no delete', async function disablesDevice() {
    await disableDevice(client, 'device-1');

    assert.deepEqual(sentRequests, [
      {
        route: 'PATCH /v1/devices/device-1',
        sentDocument: {
          data: { type: 'devices', id: 'device-1', attributes: { status: 'DISABLED' } },
        },
      },
    ]);
  });

  it('registers the bundle ID when the developer account does not have it', async function registersBundleId() {
    const sentDocuments: unknown[] = [];
    const accountWithoutBundleId: AppleRequestClient = {
      async request(method, _path, document) {
        if (method == 'GET') {
          return { data: [] };
        }

        sentDocuments.push(document);

        return { data: { type: 'bundleIds', id: 'bundle-new', attributes: {} } };
      },
    };
    const bundleIdId = await findOrCreateBundleId(accountWithoutBundleId, 'com.demo.app', 'Demo');

    assert.equal(bundleIdId, 'bundle-new');
    assert.deepEqual(sentDocuments, [
      {
        data: {
          type: 'bundleIds',
          attributes: { name: 'Demo', identifier: 'com.demo.app', platform: 'IOS' },
        },
      },
    ]);
  });

  it('stops when Apple returns a certificate or profile without its file', async function rejectsMissingFile() {
    const accountWithoutFiles: AppleRequestClient = {
      async request() {
        return { data: { id: 'created-1', attributes: {} } };
      },
    };
    const profileRequest = { name: 'Demo', bundleIdId: 'bundle-1', certificateId: 'cert-1' };

    await assert.rejects(createCertificate(accountWithoutFiles, 'csr'), {
      message: 'App Store Connect created a certificate without certificateContent.',
    });
    await assert.rejects(createProfile(accountWithoutFiles, profileRequest), {
      message: 'App Store Connect created a profile without profileContent.',
    });
  });
});
