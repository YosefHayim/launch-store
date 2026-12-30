import type { StoreSurface } from '#src/store-sync/store-surface';

/** One surface, and what was read from its store. */
interface SurfaceRead<LiveState> {
  surface: StoreSurface;
  liveState: LiveState;
}

/**
 * Reads the Apple surfaces at the same time and the Google Play surfaces one after the other.
 * Play keeps one open edit per user: a second edit would close the one another surface still reads.
 *
 * @see https://developers.google.com/android-publisher/edits
 */
export async function readSurfaces<LiveState>(
  surfaces: readonly StoreSurface[],
  readSurface: (surface: StoreSurface) => Promise<LiveState>,
): Promise<SurfaceRead<LiveState>[]> {
  async function readOneSurface(surface: StoreSurface): Promise<SurfaceRead<LiveState>> {
    const liveState = await readSurface(surface);

    return { surface, liveState };
  }

  async function readOneAfterTheOther(
    playSurfaces: readonly StoreSurface[],
  ): Promise<SurfaceRead<LiveState>[]> {
    const playReads: SurfaceRead<LiveState>[] = [];

    for (const playSurface of playSurfaces) {
      // biome-ignore lint/performance/noAwaitInLoops: Play allows one open edit at a time.
      const playRead = await readOneSurface(playSurface);

      playReads.push(playRead);
    }

    return playReads;
  }

  const appleSurfaces = surfaces.filter(function isAppleSurface(surface) {
    return surface.store == 'apple';
  });
  const playSurfaces = surfaces.filter(function isPlaySurface(surface) {
    return surface.store == 'google';
  });
  const [appleReads, playReads] = await Promise.all([
    Promise.all(appleSurfaces.map(readOneSurface)),
    readOneAfterTheOther(playSurfaces),
  ]);

  return [...appleReads, ...playReads];
}
