
import { defineConfig } from "drizzle-kit";

const databaseUrl = process.env.DATABASE_URL;
const erpnextEnabled = process.env.ERPNEXT_ENABLED === 'true';
const useMysql = databaseUrl && !databaseUrl.includes('file:') && !erpnextEnabled;

export default defineConfig({
  out: "./migrations",
  schema: useMysql ? "./shared/schema.mysql.ts" : "./shared/schema.sqlite.ts",
  dialect: useMysql ? "mysql" : "sqlite",
  dbCredentials: useMysql 
    ? { url: databaseUrl }
    : { url: "file:./local.db" },
});
