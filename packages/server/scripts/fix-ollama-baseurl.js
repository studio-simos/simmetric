// Prisma 7 requires a driver adapter — the bare `new PrismaClient()` this script
// used to build throws at construction. Same factory as generate-widget-apikey.js
// (quick 261027-k1a); the existing `finally` below already disconnects the pool.
const { createScriptPrismaClient } = require('./lib/prismaClient');

const prisma = createScriptPrismaClient();

async function main() {
  const provider = await prisma.provider.update({
    where: { id: '17c738c9-84ae-4e40-a994-98bff95178bc' },
    data: { baseUrl: 'http://localhost:11434' },
  });
  console.log('Updated provider baseUrl:', provider.baseUrl);
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
