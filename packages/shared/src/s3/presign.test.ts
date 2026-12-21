import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { getS3PresignClient } from '#src/s3/client.js';
import { getSignedPutObjectUrl } from '#src/s3/objects.js';

/**
 * Browser uploads PUT a body the server never saw. A checksum signed into the
 * URL at presign time describes an empty body, and the store rejects the real
 * upload with 400.
 */

process.env.AUTH_SECRET = 'test-secret-at-least-sixteen-characters';
process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
process.env.S3_ENDPOINT = 'http://private-rustfs:9000';
process.env.S3_PUBLIC_ENDPOINT = 'https://public-rustfs.example.test';
process.env.S3_REGION = 'us-east-1';
process.env.S3_ACCESS_KEY_ID = 'timeline';
process.env.S3_SECRET_ACCESS_KEY = 'secret';

describe('presigned uploads', () => {
  it('do not bind a body checksum the browser cannot satisfy', async () => {
    const url = new URL(
      await getSignedPutObjectUrl(
        getS3PresignClient(),
        'documents',
        'team/doc.pdf',
        'application/pdf',
      ),
    );

    expect(url.origin).toBe('https://public-rustfs.example.test');
    const params = [...url.searchParams.keys()].map((key) => key.toLowerCase());
    expect(params.filter((key) => key.includes('checksum'))).toEqual([]);
  });
});
