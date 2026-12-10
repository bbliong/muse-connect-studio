import type { MuseDesktopApi } from "../preload/appPreload";

declare global {
  interface Window {
    museApi: MuseDesktopApi;
  }
}
