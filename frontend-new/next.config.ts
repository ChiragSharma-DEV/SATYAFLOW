import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  transpilePackages: ['three', '@react-three/fiber', '@react-three/drei'],
  turbopack: {
    root: path.resolve(__dirname),
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: 'http://127.0.0.1:4005/api/:path*' // Proxy frontend REST calls directly to the Backend
      },
      {
        source: '/socket.io/:path*',
        destination: 'http://127.0.0.1:4005/socket.io/:path*' // Proxy real-time Socket connections
      }
    ];
  }
};

export default nextConfig;
