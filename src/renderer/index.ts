import type { AppConfig } from "../config";
import { FFmpegRenderer } from "./ffmpeg-renderer";
import type { VideoRenderer } from "./video-renderer";

export * from "./video-renderer";
export * from "./ffmpeg";
export * from "./ffmpeg-renderer";
export * from "./mp4-probe";
export * from "./subtitles";

export function createVideoRenderer(config: AppConfig): VideoRenderer {
  return new FFmpegRenderer(config.render.ffmpegPath, config.render.jobs);
}
