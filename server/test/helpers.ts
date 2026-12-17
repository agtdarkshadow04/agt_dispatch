import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { parseConfigText, resolveConfig } from '../config';
import type { AppContext } from '../context';
import { OperationLock, asOperationOwner } from '../dataWrite';
import { openDatabase } from '../db';
import { LogStore } from '../logs';
import { hashPassword } from '../passwords';
import { insertArticle, insertLocalMember, listCategories } from '../repository';
import type { NewArticle } from '../repository';
import { writeZip } from '../zip';
import type { AdminMember, MemberRole, SecurityLevel } from '../../src/lib/api';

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
  options: { config?: string; setupPassword?: string | null; staticDir?: string; version?: string; iamApiKey?: string | null; discordWebhooks?: Partial<AppContext['discordWebhooks']> } = {},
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
    iamApiKey: options.iamApiKey ?? null,
    discordWebhooks: { announce: null, staff: null, ...options.discordWebhooks },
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

// ------------------------------------------------------------------ members (#6)

export const MEMBER_PASSWORD = 'member password 1234';

export interface MemberOverrides {
  username?: string;
  displayName?: string;
  role?: MemberRole;
  securityLevel?: SecurityLevel;
  password?: string;
}

/** Creates a local member directly, as the Members tab would. */
export async function createMember(server: TestServer, overrides: MemberOverrides = {}): Promise<AdminMember> {
  const input = {
    username: 'reporter1', displayName: 'Reporter One', role: 'Reporter' as MemberRole, securityLevel: 0 as SecurityLevel,
    password: MEMBER_PASSWORD, ...overrides,
  };
  const passwordHash = await hashPassword(input.password);
  return asOperationOwner(() => insertLocalMember(server.context.db, {
    id: randomUUID(), username: input.username, displayName: input.displayName, role: input.role, securityLevel: input.securityLevel, passwordHash,
  }));
}

/** Signs a local member in and returns their cookie. */
export async function memberCookie(server: TestServer, username = 'reporter1', password = MEMBER_PASSWORD, rememberMe?: boolean): Promise<string> {
  const response = await server.app.inject({
    method: 'POST', url: '/api/member/login', headers: CSRF, payload: { username, password, ...(rememberMe === undefined ? {} : { rememberMe }) },
  });
  if (response.statusCode !== 200) throw new Error(`Member sign-in failed: ${response.body}`);
  return cookieFrom(response);
}

/** Writes an article straight into the database, published at level 0 in the first category unless overridden. */
export function seedArticle(server: TestServer, overrides: Partial<NewArticle> = {}): string {
  const db = server.context.db;
  const published = overrides.status === undefined || ['scheduled', 'published', 'unpublished'].includes(overrides.status);
  return asOperationOwner(() => insertArticle(db, {
    status: 'published', authorId: null, authorName: 'Reporter One', title: 'An article', body: 'The body of the article.',
    releaseDate: new Date().toISOString().slice(0, 10), categoryId: listCategories(db)[0].id, suggestedLevel: 0,
    securityLevel: published ? 0 : null, publishedAt: published ? new Date().toISOString() : null, ...overrides,
  }));
}
