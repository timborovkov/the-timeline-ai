import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { validatePublicUrl } from '#src/http/public-url.js';

describe('public URL validation', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });

  it('rejects malformed URLs', () => {
    expect(validatePublicUrl('not-a-url')).toBeTruthy();
  });

  it('rejects non-http(s) schemes', () => {
    expect(validatePublicUrl('ftp://example.com')).toMatch(/http or https/);
  });

  it('accepts https://public-host.com in production', () => {
    process.env.NODE_ENV = 'production';
    expect(validatePublicUrl('https://mcp.context7.com/mcp')).toBeNull();
  });

  it('rejects http:// in production', () => {
    process.env.NODE_ENV = 'production';
    expect(validatePublicUrl('http://example.com')).toMatch(/not allowed in production/);
  });

  it('rejects loopback in production', () => {
    process.env.NODE_ENV = 'production';
    expect(validatePublicUrl('https://localhost:8080/mcp')).toMatch(/Loopback/);
    expect(validatePublicUrl('https://127.0.0.1/mcp')).toMatch(/Loopback/);
    expect(validatePublicUrl('https://127.0.0.2/mcp')).toMatch(/public/i);
    expect(validatePublicUrl('https://[::ffff:127.0.0.1]/mcp')).toMatch(/public/i);
  });

  it('rejects every non-public IP range in production', () => {
    process.env.NODE_ENV = 'production';
    for (const url of [
      'https://0.0.0.0/mcp',
      'https://10.0.0.1/mcp',
      'https://100.64.0.1/mcp',
      'https://169.254.169.254/mcp',
      'https://172.16.0.1/mcp',
      'https://192.168.1.1/mcp',
      'https://224.0.0.1/mcp',
      'https://240.0.0.1/mcp',
      'https://[::]/mcp',
      'https://[::1]/mcp',
      'https://[fc00::1]/mcp',
      'https://[fe80::1]/mcp',
      'https://[ff00::1]/mcp',
    ]) {
      expect(validatePublicUrl(url), url).toMatch(/public/i);
    }
  });

  it('accepts direct public unicast addresses in production', () => {
    process.env.NODE_ENV = 'production';
    expect(validatePublicUrl('https://8.8.8.8/mcp')).toBeNull();
    expect(validatePublicUrl('https://[2606:4700:4700::1111]/mcp')).toBeNull();
  });

  it('allows localhost in non-production', () => {
    process.env.NODE_ENV = 'development';
    expect(validatePublicUrl('http://localhost:3000/mcp')).toBeNull();
  });
});
