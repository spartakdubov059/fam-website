// Disposable loopback MinIO only. Never imported by the application.
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
if (process.env.FAM_RU_SYNTHETIC_S3_ENDPOINT !== 'http://127.0.0.1:19000')
  throw new Error('Only the disposable loopback S3 endpoint is allowed');
const client = new S3Client({
  endpoint: process.env.FAM_RU_SYNTHETIC_S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true,
  credentials: { accessKeyId: 'synthetic-test-user', secretAccessKey: 'synthetic-test-password' },
});
try {
  await client.send(new CreateBucketCommand({ Bucket: 'synthetic-local' }));
} finally {
  client.destroy();
}
