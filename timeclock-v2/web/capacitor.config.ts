import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.timeclock.app", // change to your Play / App Store id before the first native build
  appName: "Time Clock",
  webDir: "out",
  server: { androidScheme: "https" },
  plugins: {
    PushNotifications: { presentationOptions: ["badge", "sound", "alert"] },
  },
};

export default config;
