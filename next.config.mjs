/** @type {import('next').NextConfig} */
const nextConfig = {
  // The AI sign-in screen must never sit inside another site's page.
  async headers() {
    return [{ source: "/oauth/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "Referrer-Policy", value: "no-referrer" }] }];
  },
};
export default nextConfig;
