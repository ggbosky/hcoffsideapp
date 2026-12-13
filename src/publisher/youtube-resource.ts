import type { PublishConfig } from "./config";
import type { PublicationPackage } from "./package";

export const YT_UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3";
export const YT_API_BASE = "https://www.googleapis.com/youtube/v3";
export const YT_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YT_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.force-ssl"];

/**
 * Tělo videos.insert (part=snippet,status). privacyStatus se nastavuje VŽDY explicitně –
 * bez něj by YouTube video zveřejnil jako public.
 */
export function youtubeVideoResource(pkg: PublicationPackage, cfg: PublishConfig["youtube"]) {
  const m = pkg.metadata;
  return {
    snippet: {
      title: m.title,
      description: m.description,
      tags: m.tags,
      categoryId: cfg.categoryId,
      defaultLanguage: m.language,
      defaultAudioLanguage: m.language,
    },
    status: {
      privacyStatus: cfg.privacyStatus,
      selfDeclaredMadeForKids: cfg.selfDeclaredMadeForKids,
      containsSyntheticMedia: cfg.containsSyntheticMedia,
      embeddable: true,
    },
  };
}

export const youtubeInsertUrl = (cfg: PublishConfig["youtube"]) =>
  `${YT_UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status&notifySubscribers=${cfg.notifySubscribers}`;

/** Seznam požadavků, které by živá publikace poslala – pro dry-run záznam i pro kontrolu. */
export function youtubeRequestPlan(pkg: PublicationPackage, cfg: PublishConfig["youtube"], files: { video: number | null; thumbnail: number | null; subtitles: number | null }) {
  const plan: { step: string; method: string; url: string; body?: unknown; media?: { file: string; bytes: number | null; contentType: string } }[] = [
    { step: "token", method: "POST", url: YT_TOKEN_URL, body: { grant_type: "refresh_token", client_id: "<YOUTUBE_CLIENT_ID>", client_secret: "<YOUTUBE_CLIENT_SECRET>", refresh_token: "<YOUTUBE_REFRESH_TOKEN>" } },
    {
      step: "videos.insert (resumable)",
      method: "POST",
      url: youtubeInsertUrl(cfg),
      body: youtubeVideoResource(pkg, cfg),
      media: { file: pkg.files.video ?? "(chybí video)", bytes: files.video, contentType: "video/mp4" },
    },
  ];
  if (cfg.uploadThumbnail && pkg.files.thumbnail) {
    plan.push({ step: "thumbnails.set", method: "POST", url: `${YT_UPLOAD_BASE}/thumbnails/set?videoId=<VIDEO_ID>`, media: { file: pkg.files.thumbnail, bytes: files.thumbnail, contentType: "image/png" } });
  }
  if (cfg.uploadCaptions && pkg.files.subtitles) {
    plan.push({
      step: "captions.insert",
      method: "POST",
      url: `${YT_UPLOAD_BASE}/captions?uploadType=multipart&part=snippet`,
      body: { snippet: { videoId: "<VIDEO_ID>", language: pkg.metadata.language, name: "Čeština" } },
      media: { file: pkg.files.subtitles, bytes: files.subtitles, contentType: "application/octet-stream" },
    });
  }
  if (cfg.playlistId) {
    plan.push({
      step: "playlistItems.insert",
      method: "POST",
      url: `${YT_API_BASE}/playlistItems?part=snippet`,
      body: { snippet: { playlistId: cfg.playlistId, resourceId: { kind: "youtube#video", videoId: "<VIDEO_ID>" } } },
    });
  }
  return plan;
}
