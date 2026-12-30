import type { AppleRequestClient } from '#src/apple/connection/client';
import { type AppleResource, pickResources } from '#src/apple/connection/documents';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps */
export async function findApp(
  client: AppleRequestClient,
  bundleId: string,
): Promise<AppleResource> {
  const path = `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1&fields[apps]=name,bundleId`;
  const appsDocument = await client.request('GET', path);
  // The query asks for one app, so the first resource is the bundle ID match.
  const app = pickResources(appsDocument)[0];

  if (app == null) {
    throw new Error(
      `No App Store Connect app for ${bundleId}. Create the app once in App Store Connect.`,
    );
  }

  return app;
}
