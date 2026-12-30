/** Static export: the same build runs on Netlify and inside the Capacitor apps. */
const nextConfig = {
  output: "export",
  images: { unoptimized: true },
  trailingSlash: true,
  eslint: { ignoreDuringBuilds: true },
};
export default nextConfig;
