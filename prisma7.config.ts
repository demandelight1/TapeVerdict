import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// The shadow database is only for `prisma migrate dev` on a development
// machine. It is optional: when SHADOW_DATABASE_URL is unset (for example on a
// hosted build that only runs `prisma generate`), the key is omitted rather
// than filled with a placeholder. Never point it at a production database:
// `migrate dev` resets the shadow database.
const shadowDatabaseUrl = process.env.SHADOW_DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",

  migrations: {
    path: "prisma/migrations",
  },

  datasource: {
    url: env("DATABASE_URL"),
    ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {}),
  },
});
