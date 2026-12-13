import { getAudioBucket, getS3PresignClient, getSignedGetObjectUrl } from '@timeline/shared/s3';

/** Signed playback URLs keyed by event id; an unsigned clip renders its player disabled. */
export async function signTimelineAudioUrls(
  events: { id: string; contentAudioUrl: string | null }[],
): Promise<Record<string, string>> {
  const audioEvents = events.filter((event) => event.contentAudioUrl);
  const audioUrls: Record<string, string> = {};
  if (audioEvents.length === 0) return audioUrls;
  try {
    const s3 = getS3PresignClient();
    const bucket = getAudioBucket();
    const pairs = await Promise.all(
      audioEvents.map(async (event) => {
        try {
          return [
            event.id,
            await getSignedGetObjectUrl(s3, bucket, event.contentAudioUrl ?? '', 3600),
          ] as const;
        } catch {
          return [event.id, ''] as const;
        }
      }),
    );
    for (const [id, url] of pairs) if (url) audioUrls[id] = url;
  } catch {
    return audioUrls;
  }
  return audioUrls;
}
