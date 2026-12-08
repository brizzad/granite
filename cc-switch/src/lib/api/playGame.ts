import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type PlayMode = "solo" | "host" | "join";

export interface PlayGameOptions {
  mode?: PlayMode;
  joinAddress?: string;
  port?: number;
  opengl?: boolean;
  offline?: boolean;
}

export interface PlayProgress {
  step: number;
  total: number;
  message: string;
  done: boolean;
  error: boolean;
}

export interface PlayGameInfo {
  playDir: string;
  installed: boolean;
  version: string | null;
  commit: string | null;
  godotFound: boolean;
}

export const playGameApi = {
  /** Download/update the latest main, install .NET if needed, build, import and launch the game. */
  play: (options: PlayGameOptions) => invoke<string>("granite_play_game", { options }),
  info: () => invoke<PlayGameInfo>("granite_play_game_info"),
  openFolder: () => invoke<boolean>("granite_play_game_open_folder"),
  onProgress: (cb: (p: PlayProgress) => void): Promise<UnlistenFn> =>
    listen<PlayProgress>("granite-play-progress", (event) => cb(event.payload)),
};
