import dotenv from "dotenv";
dotenv.config({ path: [".env", ".env.mac"], quiet: true });
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "server/prisma/schema.prisma",
  migrations: {
    path: "server/prisma/migrations",
    seed: "npm run db:seed",
  },
  datasource: { url: process.env.DATABASE_URL },
});
