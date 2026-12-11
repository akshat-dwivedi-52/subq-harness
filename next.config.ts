import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  // agent-accelerator ships TypeScript source (no build step), and Next does not compile code inside node_modules unless the package is listed here.
  transpilePackages: ["agent-accelerator"],
};

export default nextConfig;
