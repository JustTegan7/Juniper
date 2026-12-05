import type { ExpoConfig } from "expo/config";

// The API base URL is never hardcoded. Set EXPO_PUBLIC_API_URL (see README) for dev, EAS or release builds.
// The EAS project id is public (not a secret). Env vars can override it.
const easProjectId =
  process.env.EXPO_PUBLIC_EAS_PROJECT_ID ?? process.env.EAS_PROJECT_ID ?? "7e539dd9-fe0a-4f28-8d5b-366f89da222e";

const config: ExpoConfig = {
  name: "Juniper",
  slug: "juniper",
  scheme: "juniper",
  version: "1.0.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: "com.evergreendigital.juniper",
    supportsTablet: false,
    infoPlist: { ITSAppUsesNonExemptEncryption: false },
  },
  android: {
    package: "com.evergreendigital.juniper",
    adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#1F3D36" },
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    // Android notification color and the default channel name. The icon falls back to the app icon until a monochrome one is added.
    ["expo-notifications", { color: "#1F3D36", defaultChannel: "default" }],
    ["expo-splash-screen", { image: "./assets/splash-icon.png", backgroundColor: "#1F3D36", imageWidth: 160 }],
  ],
  experiments: { typedRoutes: true },
  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? null,
    // The EAS project id the Expo push token needs. Never hardcoded: set EXPO_PUBLIC_EAS_PROJECT_ID (or EAS_PROJECT_ID).
    // Only set when an id exists. A null id makes `eas init` think the project is linked and crash.
    ...(easProjectId ? { eas: { projectId: easProjectId } } : {}),
  },
};

export default config;
