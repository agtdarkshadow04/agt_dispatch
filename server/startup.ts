/**
 * Server log entries written at startup (AGT web app spec LOG-8, AUTH-6). Kept
 * out of index.ts so tests can check them.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { FastifyBaseLogger } from 'fastify';
import { restoreFailedMarkerPath } from './backup';
import type { AppContext } from './context';
import { SCHEMA_VERSION } from './db';
import type { Migration } from './db';
import { LOG_SCHEMA_VERSION } from './logs';
import { iamMissingName, iamStatus } from './iam';
import { DISCORD_WEBHOOKS, discordMissingName, discordStatus } from './discord';
import { getAdmin } from './repository';

/**
 * The one line the server prints before it exits 1 (SRV-8): the reason without a stack trace, for an invalid config,
 * a database or log store newer than the app or damaged, a failed restore, a missing or invalid setup password, or a
 * port it cannot listen on.
 */
export function refusalMessage(error: unknown, listen?: { host: string; port: number }): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (listen && (code === 'EADDRINUSE' || code === 'EACCES' || code === 'EADDRNOTAVAIL')) {
    return `Refusing to start: cannot listen on ${listen.host}:${listen.port} (${code}).`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `Refusing to start: ${message.split('\n')[0]}`;
}

export interface StartupInfo {
  /** Migrations applied to the main database while opening it. */
  migrations: Migration[];
  /** Migrations applied to the log store while opening it. */
  logMigrations: Migration[];
  /** The address the server listens on. */
  address: string;
}

/**
 * BAK-11: while `<dataDir>/restore-failed.json` exists, a restore failed and so did its rollback. The server refuses
 * to start (SRV-8) until the operator has restored the data by hand and deleted the marker.
 */
export function restoreFailedError(dataDir: string): string | null {
  const marker = restoreFailedMarkerPath(dataDir);
  if (!existsSync(marker)) return null;
  let backup = 'the pre-restore backup';
  try {
    const parsed = JSON.parse(readFileSync(marker, 'utf8')) as { preRestoreBackup?: unknown };
    if (typeof parsed.preRestoreBackup === 'string') backup = `the pre-restore backup ${parsed.preRestoreBackup}`;
  } catch {
    // An unreadable marker still means the restore failed.
  }
  return `A restore failed and its rollback failed too (${marker}). Restore ${backup} by hand as described in the README `
    + '(Troubleshooting: "A restore failed and the app stays in maintenance"), then delete the marker file and start the server again.';
}

/** The longest setup password, in Unicode code points as read from the environment (AUTH-5). */
export const MAX_SETUP_PASSWORD_LENGTH = 1024;

/**
 * Reads `AGT_DISPATCH_SETUP_PASSWORD`. An empty value means "not set". While no admin exists, a value longer than 1024
 * characters stops the server (AUTH-5, SRV-8): it could never be typed into a setup request. Once the admin exists
 * the value is only warned about (AUTH-6).
 */
export function readSetupPassword(raw: string | undefined, adminExists: boolean): { value: string | null; error: string | null } {
  const value = raw?.trim() || null;
  if (value !== null && !adminExists && [...raw!].length > MAX_SETUP_PASSWORD_LENGTH) {
    return { value, error: `AGT_DISPATCH_SETUP_PASSWORD is longer than ${MAX_SETUP_PASSWORD_LENGTH} characters. Set a shorter value in .env and restart.` };
  }
  return { value, error: null };
}

export function logStartup(log: FastifyBaseLogger, context: AppContext, info: StartupInfo): void {
  for (const migration of info.logMigrations) {
    log.info({ source: 'migrations', store: 'logs', version: migration.version, name: migration.name }, `Applied log store migration ${migration.name}.`);
  }
  for (const migration of info.migrations) {
    log.info({ source: 'migrations', store: 'database', version: migration.version, name: migration.name }, `Applied database migration ${migration.name}.`);
  }

  const { config } = context;
  const configFile = config.rawText === null ? null : config.filePath;
  if (configFile === null) log.warn({ source: 'config', configFile: config.filePath }, `No configuration file at ${config.filePath}; using defaults.`);

  if (getAdmin(context.db)) {
    if (context.setupPassword) {
      log.warn({ source: 'config' }, 'AGT_DISPATCH_SETUP_PASSWORD is still set but is ignored because the admin account exists. Remove it from .env and restart.');
    }
  } else if (context.setupPassword) {
    log.info({ source: 'config' }, 'No admin account exists yet. Open /admin and use AGT_DISPATCH_SETUP_PASSWORD to create it.');
  } else {
    log.warn({ source: 'config' }, 'No admin account exists and AGT_DISPATCH_SETUP_PASSWORD is not set. Set it in .env and restart to create the admin account.');
  }

  // IAM-1: AGT sign-in is on but cannot work; name what is missing, never a value.
  for (const webhook of DISCORD_WEBHOOKS) {
    const status = discordStatus(context, webhook);
    if (status.enabled && !status.available) {
      const missing = status.missing.map((item) => discordMissingName(webhook, item));
      log.warn({ source: 'config', webhook, missing }, `Discord (${webhook}) is on but not available: set ${missing.join(', ')}.`);
    }
  }
  const iam = iamStatus(context);
  if (iam.enabled && !iam.available) {
    log.warn({ source: 'config', missing: iam.missing.map(iamMissingName) },
      `AGT sign-in is on but not available: set ${iam.missing.map(iamMissingName).join(', ')}.`);
  }

  log.info({
    source: 'startup',
    version: context.version,
    schemaVersion: SCHEMA_VERSION,
    logSchemaVersion: LOG_SCHEMA_VERSION,
    address: info.address,
    configFile,
    defaults: configFile === null,
  }, `AGT Dispatch ${context.version} started on ${info.address} (${configFile === null ? 'default configuration' : `configuration from ${configFile}`}).`);
}
