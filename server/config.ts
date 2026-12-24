import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Type } from '@sinclair/typebox';
import type { Static, TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { parseDocument } from 'yaml';
import { MEMBER_ROLES } from '../src/lib/api';
import type { MemberRole } from '../src/lib/api';
import { MAX_IMAGE_BYTES } from '../src/lib/uploads';
const HttpUrl = Type.String({ pattern: '^https?://', maxLength: 2000 });
const PositiveInt = (maximum: number) => Type.Integer({ minimum: 1, maximum });
/** Log retention limits (AGT web app spec LOG-16). The audit minimum of 30 days is deliberate. */
const LOG_LIMITS = {
  serverRetentionDays: Type.Integer({ minimum: 1, maximum: 3650 }),
  serverMaxEntries: Type.Integer({ minimum: 1000, maximum: 10_000_000 }),
  auditRetentionDays: Type.Integer({ minimum: 30, maximum: 3650 }),
  auditMaxEntries: Type.Integer({ minimum: 10_000, maximum: 10_000_000 }),
};
/** The news settings (plan §10). */
const NEWS_LIMITS = {
  frontPageDays: Type.Integer({ minimum: 1, maximum: 365 }),
  pageSize: Type.Integer({ minimum: 10, maximum: 100 }),
};
const MemberRoleSchema = Type.Union([Type.Literal('Reader'), Type.Literal('Reporter'), Type.Literal('Editor'), Type.Literal('Chief Editor')]) satisfies { anyOf: { const: (typeof MEMBER_ROLES)[number] }[] };
/** The largest image an upload may be (SEC-9): at most 10 MB. */
const MAX_IMAGE_BYTES_SCHEMA = Type.Integer({ minimum: 1024, maximum: MAX_IMAGE_BYTES });
/** Remember me (MEM-11): 1–90 days. */
const REMEMBER_ME_DAYS = Type.Integer({ minimum: 1, maximum: 90 });
/** `civilizations.syncIntervalHours` (FET-1): 0 means only when the Admin asks. */
const SYNC_INTERVAL_HOURS = Type.Integer({ minimum: 0, maximum: 168 });
const RateLimit = Type.Object({
  max: Type.Optional(PositiveInt(10_000)),
  windowMinutes: Type.Optional(PositiveInt(1440)),
}, { additionalProperties: false });

/**
 * Schema of `config.yaml`. Every key is optional; unknown keys are rejected.
 * Keys listed in `EDITABLE_SETTINGS` can alternatively be set from the admin
 * dashboard, but only while the config file does not define them.
 */
export const ConfigFileSchema = Type.Object({
  server: Type.Optional(Type.Object({
    host: Type.Optional(Type.String({ minLength: 1 })),
    port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
    trustProxy: Type.Optional(Type.Union([Type.Boolean(), Type.String({ minLength: 1 }), Type.Array(Type.String({ minLength: 1 }))])),
    logLevel: Type.Optional(Type.Union(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'].map((level) => Type.Literal(level)))),
  }, { additionalProperties: false })),
  storage: Type.Optional(Type.Object({
    dataDir: Type.Optional(Type.String({ minLength: 1 })),
    databaseFile: Type.Optional(Type.String({ minLength: 1 })),
    uploadsDir: Type.Optional(Type.String({ minLength: 1 })),
    backupsDir: Type.Optional(Type.String({ minLength: 1 })),
    logDatabaseFile: Type.Optional(Type.String({ minLength: 1 })),
  }, { additionalProperties: false })),
  session: Type.Optional(Type.Object({
    ttlHours: Type.Optional(PositiveInt(24 * 90)),
    secureCookie: Type.Optional(Type.Union([Type.Boolean(), Type.Literal('auto')])),
    rememberMe: Type.Optional(Type.Boolean()),
    rememberMeDays: Type.Optional(REMEMBER_ME_DAYS),
  }, { additionalProperties: false })),
  rateLimits: Type.Optional(Type.Object({
    login: Type.Optional(RateLimit),
    setup: Type.Optional(RateLimit),
    adminUploads: Type.Optional(RateLimit),
    memberUploads: Type.Optional(RateLimit),
  }, { additionalProperties: false })),
  site: Type.Optional(Type.Object({
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    supportUrl: Type.Optional(HttpUrl),
    publicUrl: Type.Optional(Type.String({ pattern: '^https?://[^/?#]+(/[^?#]*)?$', maxLength: 2000 })),
  }, { additionalProperties: false })),
  uploads: Type.Optional(Type.Object({
    maxImageBytes: Type.Optional(MAX_IMAGE_BYTES_SCHEMA),
    membersManage: Type.Optional(Type.Boolean()),
  }, { additionalProperties: false })),
  news: Type.Optional(Type.Object({
    frontPageDays: Type.Optional(NEWS_LIMITS.frontPageDays),
    pageSize: Type.Optional(NEWS_LIMITS.pageSize),
  }, { additionalProperties: false })),
  backup: Type.Optional(Type.Object({
    maxZipBytes: Type.Optional(Type.Integer({ minimum: 1024, maximum: 2 * 1024 ** 3 })),
    maxUncompressedBytes: Type.Optional(Type.Integer({ minimum: 1024, maximum: 8 * 1024 ** 3 })),
    maxEntries: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })),
  }, { additionalProperties: false })),
  iam: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    appId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 60 })),
    defaultRole: Type.Optional(MemberRoleSchema),
    roleMap: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 200 }), MemberRoleSchema)),
  }, { additionalProperties: false })),
  discord: Type.Optional(Type.Object({
    announce: Type.Optional(Type.Object({ enabled: Type.Optional(Type.Boolean()) }, { additionalProperties: false })),
    staff: Type.Optional(Type.Object({ enabled: Type.Optional(Type.Boolean()) }, { additionalProperties: false })),
    timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
  }, { additionalProperties: false })),
  // The civilization list's fetch (#11, plan §5.3, spec §10.10 FET-1).
  civilizations: Type.Optional(Type.Object({
    sourceUrl: Type.Optional(Type.String({ maxLength: 2000 })),
    timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
    maxBytes: Type.Optional(Type.Integer({ minimum: 1024, maximum: 10_485_760 })),
    syncIntervalHours: Type.Optional(SYNC_INTERVAL_HOURS),
  }, { additionalProperties: false })),
  // The embed (#12, plan §8, spec §10.11 EMB-2): the origins that may frame /embed; config file only.
  embed: Type.Optional(Type.Object({
    allowedOrigins: Type.Optional(Type.Array(Type.String({ maxLength: 300 }), { maxItems: 100 })),
  }, { additionalProperties: false })),
  logs: Type.Optional(Type.Object({
    serverRetentionDays: Type.Optional(LOG_LIMITS.serverRetentionDays),
    serverMaxEntries: Type.Optional(LOG_LIMITS.serverMaxEntries),
    auditRetentionDays: Type.Optional(LOG_LIMITS.auditRetentionDays),
    auditMaxEntries: Type.Optional(LOG_LIMITS.auditMaxEntries),
  }, { additionalProperties: false })),
}, { additionalProperties: false });

export type ConfigFile = Static<typeof ConfigFileSchema>;

interface SettingDefinition {
  schema: TSchema;
  default: unknown;
  description: string;
}

/** Settings that may be edited in the dashboard unless `config.yaml` defines them. */
export const EDITABLE_SETTINGS = {
  'site.title': { schema: Type.String({ minLength: 1, maxLength: 100 }), default: 'AGT Dispatch', description: 'Site title shown in the browser tab.' },
  'site.supportUrl': { schema: HttpUrl, default: 'https://www.nms-agt.com/support', description: 'Bug report / support link in the footer.' },
  'news.frontPageDays': { schema: NEWS_LIMITS.frontPageDays, default: 60, description: 'Days GET /api/articles/front-page covers (1–365); the front page itself lists every article.' },
  'news.pageSize': { schema: NEWS_LIMITS.pageSize, default: 25, description: 'Articles per page of older articles and search results (10–100).' },
  'uploads.maxImageBytes': { schema: MAX_IMAGE_BYTES_SCHEMA, default: MAX_IMAGE_BYTES, description: 'Largest image a member may upload, in bytes (at most 10 MB).' },
  'uploads.membersManage': { schema: Type.Boolean(), default: true, description: 'Members manage their own images on a My images page (UPL-5).' },
  'backup.maxZipBytes': { schema: Type.Integer({ minimum: 1024, maximum: 2 * 1024 ** 3 }), default: 200 * 1024 ** 2, description: 'Maximum size of a backup ZIP upload in bytes.' },
  'backup.maxUncompressedBytes': { schema: Type.Integer({ minimum: 1024, maximum: 8 * 1024 ** 3 }), default: 1024 ** 3, description: 'Maximum total uncompressed size of a backup ZIP in bytes.' },
  'backup.maxEntries': { schema: Type.Integer({ minimum: 1, maximum: 100_000 }), default: 10_000, description: 'Maximum number of entries in a backup ZIP.' },
  'session.rememberMe': { schema: Type.Boolean(), default: false, description: 'Remember me: members may choose to stay signed in on a device (MEM-11).' },
  'session.rememberMeDays': { schema: REMEMBER_ME_DAYS, default: 30, description: 'Days a remembered member session lasts after its last use (1–90).' },
  'iam.enabled': { schema: Type.Boolean(), default: false, description: 'AGT sign-in: members sign in with their AGT account through AGT IAM. Needs iam.baseUrl, iam.appId and AGT_DISPATCH_IAM_API_KEY.' },
  'discord.announce.enabled': { schema: Type.Boolean(), default: false, description: 'Discord announcements of level-0 articles an Editor chose to announce (DSC-1). Needs AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL and site.publicUrl.' },
  'discord.staff.enabled': { schema: Type.Boolean(), default: false, description: 'Discord notifications to Editors: submissions, proposed edits and deletion requests (DSC-1). Needs AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL and site.publicUrl.' },
  'civilizations.syncIntervalHours': { schema: SYNC_INTERVAL_HOURS, default: 0, description: 'Hours between automatic syncs of the civilization list from civilizations.sourceUrl (0 = only when the Admin asks, else 1–168).' },
  'logs.serverRetentionDays': { schema: LOG_LIMITS.serverRetentionDays, default: 30, description: 'Days server log entries are kept (1–3650).' },
  'logs.serverMaxEntries': { schema: LOG_LIMITS.serverMaxEntries, default: 100_000, description: 'Maximum number of server log entries; the oldest are deleted first.' },
  'logs.auditRetentionDays': { schema: LOG_LIMITS.auditRetentionDays, default: 365, description: 'Days audit log entries are kept (at least 30).' },
  'logs.auditMaxEntries': { schema: LOG_LIMITS.auditMaxEntries, default: 1_000_000, description: 'Maximum number of audit log entries; failed and denied attempts are deleted first.' },
} satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof EDITABLE_SETTINGS;
export const SETTING_KEYS = Object.keys(EDITABLE_SETTINGS) as SettingKey[];

export interface ResolvedConfig {
  /** The parsed file, used to know which keys the operator defined. */
  file: ConfigFile;
  /** Raw text of the config file exactly as mounted, or null when absent. */
  rawText: string | null;
  filePath: string;
  host: string;
  port: number;
  trustProxy: boolean | string | string[];
  logLevel: string;
  dataDir: string;
  databaseFile: string;
  uploadsDir: string;
  backupsDir: string;
  /** The log store (server log and audit log), never part of a backup. */
  logDatabaseFile: string;
  /** `site.publicUrl` without a trailing slash, or null when unset (CFG-5: config file only). */
  publicUrl: string | null;
  sessionTtlHours: number;
  secureCookie: boolean | 'auto';
  rateLimits: Record<'login' | 'setup' | 'adminUploads' | 'memberUploads', { max: number; windowMinutes: number }>;
  /** AGT sign-in (IAM-1); `iam.enabled` is a dashboard setting. */
  iam: {
    baseUrl: string | null;
    appId: string | null;
    timeoutSeconds: number;
    defaultRole: MemberRole;
    roleMap: Record<string, MemberRole>;
  };
  /** Discord (DSC-1); the switches are dashboard settings, the webhook URLs secrets in the environment. */
  discord: { timeoutSeconds: number };
  /** The civilization list's fetch (FET-1): `sourceUrl` is null when fetching is off. */
  civilizations: { sourceUrl: string | null; timeoutSeconds: number; maxBytes: number };
  /** The embed (EMB-2): the origins that may frame `/embed`, `['*']` for any, `[]` for none. */
  embed: { allowedOrigins: string[] };
}

/** The AGT civilization directory's CSV, the default `civilizations.sourceUrl` (FET-1, plan §5.3). */
export const DEFAULT_CIVILIZATIONS_URL = 'https://civ.nms-agt.com/civilizations.csv';

/** AGT's own sites, the default `embed.allowedOrigins` (plan §8): the wildcard does not match the bare domain. */
export const DEFAULT_EMBED_ORIGINS = ['https://nms-agt.com', 'https://*.nms-agt.com'];

/**
 * `embed.allowedOrigins` (EMB-2, CFG-3): each entry `https://host` or `https://host:port`, where the host may start
 * with `*.` for its subdomains; `http://` only for a loopback host; or the single entry `*`. Written as the browser
 * writes an origin (lower case, no path, no default port), since `frame-ancestors` compares them as written.
 */
export function checkEmbedOrigins(origins: string[]): string[] {
  if (origins.includes('*')) {
    if (origins.length !== 1) throw new ConfigError('Invalid config.yaml: embed.allowedOrigins may hold * only on its own.');
    return ['*'];
  }
  for (const origin of origins) {
    const invalid = () => new ConfigError(`Invalid config.yaml: embed.allowedOrigins entry ${JSON.stringify(origin)} is not an origin `
      + 'like https://example.org, https://*.example.org or https://example.org:8443 (http:// only for a loopback host).');
    // Only the characters a host and port may hold, so nothing else (a `;`, a quote, a space) reaches the CSP.
    const match = /^(https?):\/\/(\*\.)?([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/.exec(origin);
    if (!match) throw invalid();
    const [, scheme, wildcard = '', host, port = ''] = match;
    const hostAndPort = `${host}${port}`;
    // Each label 1–63 letters, digits or inner hyphens: no empty label, no leading or trailing dot or hyphen. A browser
    // never reports an origin like `https://example.org.`, so such an entry would match nothing without a word.
    if (!host.startsWith('[') && !host.split('.').every((label) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label))) throw invalid();
    // A wildcard needs a host with a dot: `https://*.com` would let every .com site frame the embed.
    if (wildcard && !host.includes('.')) throw invalid();
    let url: URL;
    try {
      url = new URL(`${scheme}://${wildcard ? 'x.' : ''}${hostAndPort}`);
    } catch {
      throw invalid();
    }
    if (url.username || url.password || url.origin !== `${scheme}://${wildcard ? 'x.' : ''}${hostAndPort}`) throw invalid();
    if (scheme === 'http' && (wildcard || !isLoopbackHost(url.hostname))) throw invalid();
  }
  return [...origins];
}

/** True for `localhost`, `127.0.0.0/8` and `::1` (IAM-2). */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * `civilizations.sourceUrl` (FET-1, CFG-3): `https://`, or `http://` to a loopback host; no credentials or fragment, a
 * query allowed. An empty value turns fetching off (null).
 */
export function checkListSourceUrl(key: string, value: string): string | null {
  if (value === '') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`Invalid config.yaml: ${key} is not a URL.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new ConfigError(`Invalid config.yaml: ${key} must use https:// (http:// only for a loopback host).`);
  }
  if (url.username || url.password || url.hash || value.includes('#')) {
    throw new ConfigError(`Invalid config.yaml: ${key} must not contain credentials or a fragment.`);
  }
  return value;
}

/** `iam.baseUrl` (IAM-2, CFG-3): `https://`, or `http://` to a loopback host; no credentials, query or fragment. */
export function checkIamBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('Invalid config.yaml: iam.baseUrl is not a URL.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new ConfigError('Invalid config.yaml: iam.baseUrl must use https:// (http:// only for a loopback host).');
  }
  if (url.username || url.password || url.search || url.hash || value.includes('?') || value.includes('#')) {
    throw new ConfigError('Invalid config.yaml: iam.baseUrl must not contain credentials, a query or a fragment.');
  }
  return value;
}

export class ConfigError extends Error {}

/** Reads a dotted key such as `site.title` from the parsed file. */
export function getFileValue(file: ConfigFile, key: string): unknown {
  let value: unknown = file;
  for (const part of key.split('.')) {
    if (value === null || typeof value !== 'object' || !(part in value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

export function parseConfigText(text: string): ConfigFile {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new ConfigError(`config.yaml is not valid YAML: ${document.errors[0].message}`);
  }
  const data = document.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new ConfigError('config.yaml must contain a mapping of keys at the top level.');
  }
  const errors = [...Value.Errors(ConfigFileSchema, data)];
  if (errors.length > 0) {
    const messages = errors.slice(0, 5).map((error) => {
      const key = error.path.replace(/^\//, '').replaceAll('/', '.') || '(root)';
      return `${key}: ${error.message}`;
    });
    throw new ConfigError(`Invalid config.yaml: ${messages.join('; ')}`);
  }
  return data as ConfigFile;
}

/** The listen address when `server.host` is not in config.yaml (SEC-4). The Dockerfile sets `AGT_DISPATCH_SERVER_HOST=0.0.0.0`. */
export const DEFAULT_HOST = '127.0.0.1';

/** The app's port in the spec's app registry (§2.1). */
export const DEFAULT_PORT = 8084;

export function resolveConfig(
  file: ConfigFile,
  rawText: string | null,
  filePath: string,
  baseDir = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): ResolvedConfig {
  const dataDir = path.resolve(baseDir, file.storage?.dataDir ?? 'data');
  const inData = (value: string | undefined, fallback: string) => path.resolve(dataDir, value ?? fallback);
  const rate = (value: { max?: number; windowMinutes?: number } | undefined, max: number, windowMinutes: number) => ({
    max: value?.max ?? max,
    windowMinutes: value?.windowMinutes ?? windowMinutes,
  });
  return {
    file,
    rawText,
    filePath,
    // config.yaml > AGT_DISPATCH_SERVER_HOST > loopback only (CFG-2).
    host: file.server?.host ?? (env.AGT_DISPATCH_SERVER_HOST?.trim() || DEFAULT_HOST),
    port: file.server?.port ?? DEFAULT_PORT,
    trustProxy: file.server?.trustProxy ?? false,
    logLevel: file.server?.logLevel ?? 'info',
    dataDir,
    databaseFile: inData(file.storage?.databaseFile, 'agt-dispatch.sqlite'),
    uploadsDir: inData(file.storage?.uploadsDir, 'uploads'),
    backupsDir: inData(file.storage?.backupsDir, 'backups'),
    logDatabaseFile: inData(file.storage?.logDatabaseFile, 'logs.sqlite'),
    publicUrl: file.site?.publicUrl?.replace(/\/+$/, '') ?? null,
    sessionTtlHours: file.session?.ttlHours ?? 12,
    secureCookie: file.session?.secureCookie ?? 'auto',
    rateLimits: {
      login: rate(file.rateLimits?.login, 10, 15),
      setup: rate(file.rateLimits?.setup, 10, 15),
      adminUploads: rate(file.rateLimits?.adminUploads, 120, 15),
      memberUploads: rate(file.rateLimits?.memberUploads, 60, 15),
    },
    iam: {
      baseUrl: file.iam?.baseUrl === undefined ? null : checkIamBaseUrl(file.iam.baseUrl),
      appId: file.iam?.appId ?? null,
      timeoutSeconds: file.iam?.timeoutSeconds ?? 10,
      defaultRole: file.iam?.defaultRole ?? 'Reader',
      roleMap: file.iam?.roleMap ?? {},
    },
    discord: { timeoutSeconds: file.discord?.timeoutSeconds ?? 10 },
    civilizations: {
      sourceUrl: checkListSourceUrl('civilizations.sourceUrl', file.civilizations?.sourceUrl ?? DEFAULT_CIVILIZATIONS_URL),
      timeoutSeconds: file.civilizations?.timeoutSeconds ?? 10,
      maxBytes: file.civilizations?.maxBytes ?? 1_048_576,
    },
    embed: { allowedOrigins: checkEmbedOrigins(file.embed?.allowedOrigins ?? DEFAULT_EMBED_ORIGINS) },
  };
}

/**
 * Loads and validates the config file. A missing file means "all defaults".
 * Relative storage paths resolve against the working directory.
 */
export function loadConfig(filePath: string): ResolvedConfig {
  let rawText: string | null = null;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ConfigError(`Unable to read ${filePath}: ${(error as Error).message}`);
    }
  }
  const file = rawText === null ? {} : parseConfigText(rawText);
  return resolveConfig(file, rawText, filePath);
}
