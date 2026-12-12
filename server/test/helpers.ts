import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { parseConfigText, resolveConfig } from '../config';
import type { AppContext } from '../context';
import { OperationLock } from '../dataWrite';
import { openDatabase } from '../db';
import { LogStore } from '../logs';
import { writeZip } from '../zip';

export const SETUP_PASSWORD = 'temporary-setup-password';
export const ADMIN = { username: 'admin', password: 'correct horse battery staple' };
export const CSRF = { 'x-agt-request': '1' };

export interface TestServer {
  app: FastifyInstance;
  context: AppContext;
  dir: string;
  close(): Promise<void>;
}

export async function createTestServer(
  options: { config?: string; setupPassword?: string | null; staticDir?: string; version?: string } = {},
): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-test-'));
  const configText = options.config ?? '';
  const file = parseConfigText(configText);
  const config = resolveConfig(file, configText || null, path.join(dir, 'config.yaml'), dir);
  const context: AppContext = {
    config,
    db: openDatabase(config.databaseFile),
    logs: LogStore.open(config.logDatabaseFile),
    setupPassword: options.setupPassword === undefined ? SETUP_PASSWORD : options.setupPassword,
    version: options.version ?? 'test',
    operation: new OperationLock(),
  };
  const app = await buildApp(context, { staticDir: options.staticDir });
  return {
    app,
    context,
    dir,
    close: async () => {
      await app.close();
      context.db.close();
      context.logs.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function cookieFrom(response: { headers: Record<string, unknown> }): string {
  const header = response.headers['set-cookie'];
  const value = Array.isArray(header) ? header[0] : String(header ?? '');
  return value.split(';')[0];
}

export async function setupAdmin(server: TestServer): Promise<string> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/setup',
    headers: CSRF,
    payload: { setupPassword: SETUP_PASSWORD, ...ADMIN },
  });
  if (response.statusCode !== 201) throw new Error(`Setup failed: ${response.body}`);
  return cookieFrom(response);
}

export interface MultipartFile { name: string; fileName: string; contentType: string; data: Buffer }

export function multipart(fields: Record<string, string>, files: MultipartFile[] = []) {
  const boundary = `----agt${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.fileName}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ));
    chunks.push(file.data, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function makeZip(dir: string, name: string, files: { name: string; data?: Buffer | string }[]): Promise<Buffer> {
  const zipPath = path.join(dir, name);
  await writeZip(zipPath, files);
  return readFileSync(zipPath);
}

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
