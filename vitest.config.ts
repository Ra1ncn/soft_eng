import dotenv from "dotenv";
dotenv.config({ path: [".env", ".env.mac"], quiet: true });
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["shared/**/*.test.ts", "server/**/*.test.ts", "client/**/*.test.ts"] } });
