import queueConfig from './queue.config';
import storageConfig from './storage.config';
import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ACCESS_KEY: 'access',
  S3_SECRET_KEY: 'secret-key',
  S3_BUCKET: 'bucket',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    const value = result.value as Record<string, unknown>;
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage (S3_*)', () => {
  it.each(['S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET'])(
    'should reject a missing %s',
    (key) => {
      const env: Record<string, string> = { ...requiredEnv };
      delete env[key];
      const { error } = envValidationSchema.validate(env, {
        allowUnknown: true,
        abortEarly: false,
      });
      expect(error).toBeDefined();
      expect(error!.message).toContain(key);
    },
  );

  it('should reject a non-URI S3_ENDPOINT', () => {
    const { error } = validate({ S3_ENDPOINT: 'not a uri' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ENDPOINT');
  });

  it('should apply storage defaults when optional keys are not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    const value = result.value as Record<string, unknown>;
    expect(value.S3_ENDPOINT).toBe('http://minio:9000');
    expect(value.S3_PUBLIC_ENDPOINT).toBe('http://localhost:9000');
    expect(value.S3_REGION).toBe('us-east-1');
  });
});

describe('envValidationSchema — queue (QUEUE_*)', () => {
  it('should apply queue defaults when keys are not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    const value = result.value as Record<string, unknown>;
    expect(value.QUEUE_HOST).toBe('valkey');
    expect(value.QUEUE_PORT).toBe(6379);
    expect(value.QUEUE_PREFIX).toBe('streamtube');
  });

  it('should reject an out-of-range QUEUE_PORT', () => {
    const { error } = validate({ QUEUE_PORT: '70000' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('QUEUE_PORT');
  });
});

describe('test environment overrides (test/setup-test-env.ts)', () => {
  it('should resolve storage to the test bucket and internal endpoint', () => {
    const storage = storageConfig();
    expect(process.env.S3_TEST_BUCKET).toBeDefined();
    expect(storage.bucket).toBe(process.env.S3_TEST_BUCKET);
    expect(storage.publicEndpoint).toBe(process.env.S3_ENDPOINT);
  });

  it('should resolve the queue prefix to the test prefix', () => {
    expect(process.env.QUEUE_TEST_PREFIX).toBeDefined();
    expect(queueConfig().prefix).toBe(process.env.QUEUE_TEST_PREFIX);
  });
});
