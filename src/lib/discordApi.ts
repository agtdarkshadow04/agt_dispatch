/**
 * The Admin's Discord calls (#11, plan §7, spec DSC-5), through `apiRequest()` (FE-2): each webhook's status with its
 * message counts and the latest messages given up, and a test message.
 */
import type { DiscordWebhookStatus } from './api';
import { apiRequest } from './client';

export type DiscordWebhookName = DiscordWebhookStatus['name'];
export type DiscordEvent = 'published' | 'submitted' | 'revision' | 'deletion_request';

export interface DiscordOverview {
  webhooks: (DiscordWebhookStatus & { counts: { pending: number; sent: number; failed: number } })[];
  /** The latest messages given up, newest first. */
  failed: {
    id: string;
    webhook: DiscordWebhookName;
    event: DiscordEvent;
    articleId: string;
    articleTitle: string;
    attempts: number;
    /** `timeout`, `network`, `rate_limited`, `http_<status>`, `restored` or `unavailable`. */
    error: string;
    updatedAt: string;
  }[];
}

export const discordOverview = () => apiRequest<DiscordOverview>('/api/admin/discord');

export const sendDiscordTest = (webhook: DiscordWebhookName) =>
  apiRequest<{ sent: boolean; error: string | null }>('/api/admin/discord/test', { method: 'POST', json: { webhook } });

/** The reason code's translation key and placeholders: `http_<status>` keeps its status. */
export function discordReason(code: string): { key: 'timeout' | 'network' | 'rate_limited' | 'http' | 'restored' | 'unavailable' | 'other'; status?: string } {
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return { key: 'http', status: http[1] };
  if (code === 'timeout' || code === 'network' || code === 'rate_limited' || code === 'restored' || code === 'unavailable') return { key: code };
  return { key: 'other' };
}
