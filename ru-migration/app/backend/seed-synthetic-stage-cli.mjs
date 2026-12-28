// Explicit operator action. Never invoked by the server or container entry point.
import { stagingConfiguration, verifyStagingMarker } from './staging-server.mjs';
import { seedSyntheticStage } from './synthetic-stage-seed.mjs';
import { createYdbCredentials } from './auth/ydb-credentials.mjs';
import { createS3PendingImageStore } from './media/s3-pending-store.mjs';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import sharp from 'sharp';

let driver, images;
try {
  const config = stagingConfiguration(process.env);
  if (process.env.FAM_RU_STAGE_SEED_CONFIRM !== config.marker) throw new Error();
  driver = new Driver(config.runtimeEnv.FAM_RU_DATABASE_URL, {
    credentialsProvider: createYdbCredentials(config.runtimeEnv),
  });
  await driver.ready(AbortSignal.timeout(12000));
  const sql = query(driver);
  await verifyStagingMarker(sql, config.marker);
  images = createS3PendingImageStore(config.runtimeEnv);
  if (!await images.checkAvailability()) throw new Error();
  console.log(JSON.stringify(await seedSyntheticStage({ sql, images, sharp, marker: config.marker })));
} catch {
  console.error('SYNTHETIC_SEED_REFUSED_OR_INCOMPLETE');
  process.exitCode = 1;
} finally {
  images?.close();
  await driver?.close();
}
