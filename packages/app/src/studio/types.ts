export interface StudioVersion {
  id: string;
  message: string;
  thumbnail: string | null;
  at: number;
  current: boolean;
}

export interface StudioApp {
  name: string;
  title: string;
  path: string;
  url: string | null;
  prompt: string;
  versions: StudioVersion[];
  progress: string;
}

export interface FoundAgent {
  id: string;
  name: string;
  detail: string;
  ready: boolean;
}

export interface ReadinessGap {
  id: "node" | "model";
  message: string;
  action: "install-node" | "install-agy" | "sign-in-agy" | "set-model";
}

export type DeviceSize = "desktop" | "tablet" | "phone";
