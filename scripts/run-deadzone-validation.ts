import 'dotenv/config';
import { closePool } from '../src/db/index.ts';
import { pgDeadZoneRepository } from '../src/db/queries/deadzone.ts';
import { loadConfig } from '../src/server/config.ts';
import { runDeadZoneValidationJob } from '../src/server/deadzone/validationJob.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  const summary = await runDeadZoneValidationJob(pgDeadZoneRepository, {
    confirmationThreshold: config.confirmationThreshold,
    rollingWindowDays: config.deadZoneRollingWindowDays,
    demotionWindowDays: config.deadZoneDemotionWindowDays,
  });
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Dead-zone validation failed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
