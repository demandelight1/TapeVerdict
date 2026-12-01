// Web app manifest (Next.js metadata file convention: served at /manifest.webmanifest
// and linked from every page). The only manifest in the project. Browser-tab
// favicons come from the app/ file conventions (favicon.ico, icon1-3.png,
// apple-icon.png); the manifest adds the Android home-screen icons.
import { MESSAGES } from "../lib/web/i18n.js";

export default function manifest() {
  return {
    name: "TapeVerdict",
    short_name: "TapeVerdict",
    description: MESSAGES.en["meta.description"],
    start_url: "/",
    display: "browser",
    background_color: "#090c0c",
    theme_color: "#090c0c",
    icons: [
      { src: "/icons/android-chrome-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/android-chrome-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/tapeverdict-icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
