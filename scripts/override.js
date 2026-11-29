// Hand-review override command (local operator use).
//   npm run override -- show 1.2.344.tape
//   npm run override -- set 1.2.344.tape YELLOW --note "Reviewed: ..." --reviewer "Name" --yes
//   npm run override -- clear 1.2.344.tape --yes
import { prisma } from "../lib/prisma.js";
import { databaseName, OperatorError, overrideCommand } from "../lib/phase8-operator.js";

try {
  console.log(`Database: ${await databaseName(prisma)}\n`);
  await overrideCommand({ prisma, argv: process.argv.slice(2) });
} catch (error) {
  console.error(error instanceof OperatorError || error instanceof TypeError ? `Error: ${error.message}` : `Error: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
