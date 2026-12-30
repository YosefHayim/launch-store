import type { AppleRequestClient } from '#src/apple/connection/client';
import { type AppleResource, pickResources } from '#src/apple/connection/documents';

interface FindBuildOptions {
  client: AppleRequestClient;
  appId: string;
  version: string;
  buildNumber: number | null;
}

/**
 * The processed build with this app version and this exact build number, or the newest
 * processed build of the version when buildNumber is null. A build's own version attribute
 * is its build number; the app version lives on its preReleaseVersion.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 */
export async function findBuild({
  client,
  appId,
  version,
  buildNumber,
}: FindBuildOptions): Promise<AppleResource | null> {
  const versionPath = `/builds?filter[app]=${appId}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&filter[processingState]=VALID&limit=1&fields[builds]=version,processingState`;
  let path = `${versionPath}&sort=-uploadedDate`;

  if (buildNumber != null) {
    path = `${versionPath}&filter[version]=${String(buildNumber)}`;
  }

  const buildsDocument = await client.request('GET', path);
  const builds = pickResources(buildsDocument);

  return builds[0] ?? null;
}
