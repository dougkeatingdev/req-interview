import { createApp } from "./app.ts";
import { StateRepository } from "./db/repository.ts";
import { createDatabase } from "./db/schema.ts";
import { seedDemoProject } from "./seed.ts";

const db = createDatabase();
const repo = new StateRepository(db);

// Seed a default demo project if database is empty so the UI is immediately rich and interactive
if (repo.listProjects().length === 0) {
  await seedDemoProject(repo);
  console.log("[Seed] Created default demo project: FieldOps Order & ERP Modernization");
}

const app = createApp(repo);
const port = Number(process.env.PORT ?? 3001);

console.log(`AI Requirements Elicitation API running at http://localhost:${port}`);

export default {
  port,
  fetch: app.fetch,
};
