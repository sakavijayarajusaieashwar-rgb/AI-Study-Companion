import assert from 'node:assert/strict';
import test from 'node:test';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/test';
process.env.JWT_SECRET ??= 'cors-test-secret-at-least-32-characters';
process.env.FRONTEND_ORIGIN = 'http://localhost:5173';

test('CORS accepts the configured frontend and its loopback alias only', async () => {
  const { app } = await import('../src/app.js');
  const server = app.listen(0, '127.0.0.1');

  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/auth/login`;
    const preflight = (origin: string) =>
      fetch(url, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      });

    const loopbackResponse = await preflight('http://127.0.0.1:5173');
    assert.equal(loopbackResponse.status, 204);
    assert.equal(
      loopbackResponse.headers.get('access-control-allow-origin'),
      'http://127.0.0.1:5173',
    );

    const otherOriginResponse = await preflight('http://localhost:5174');
    assert.equal(otherOriginResponse.headers.get('access-control-allow-origin'), null);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
