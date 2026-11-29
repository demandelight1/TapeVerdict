// Mistake reports (local operator use).
//   npm run mistakes:list                 open reports, oldest first
//   npm run mistakes:list -- --all
//   npm run mistakes -- status 3 RESOLVED --yes
import { prisma } from "../lib/prisma.js";
import { databaseName, mistakesCommand, OperatorError } from "../lib/phase8-operator.js";

try {
  console.log(`Database: ${await databaseName(prisma)}\n`);
  await mistakesCommand({ prisma, argv: process.argv.slice(2) });
} catch (error) {
  console.error(error instanceof OperatorError ? `Error: ${error.message}` : `Error: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
