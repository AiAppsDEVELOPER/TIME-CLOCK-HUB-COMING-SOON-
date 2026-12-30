import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        navy: { 950: "#060D17", 900: "#0B1626", 800: "#13233A", 700: "#1C3352" },
        brand: { DEFAULT: "#1D4ED8", dark: "#1E3A8A" },
      },
    },
  },
  plugins: [],
} satisfies Config;
