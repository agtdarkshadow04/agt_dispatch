import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Articles for the browser tests (#7), written straight into the server's database with plain SQL: until the article
 * form and workflow (#8) exist, nothing else can create them, and the browser tests do not import server code.
 * SQLite's WAL lets this process write while the server runs. The search entry is written as the repository does.
 */

export interface TestArticle {
  title: string;
  body?: string;
  summary?: string;
  releaseDate: string;
  location?: string;
  level?: number;
  status?: 'published' | 'draft';
  pinned?: boolean;
  civilization?: string;
  authorName?: string;
  /** The member who wrote it (#10's author pages); none, as for a deleted member, by default. */
  authorId?: string;
  /** A cover image by URL, with its text alternative (#9; the embed's thumbnails, #12). */
  cover?: { url: string; alt: string };
}

const databaseFile = () => path.join(process.env.DISPATCH_E2E_DIR ?? '', 'data', 'agt-dispatch.sqlite');

/** Inserts the articles and returns their IDs, in order. */
export function seedArticles(articles: TestArticle[]): string[] {
  const db = new Database(databaseFile());
  try {
    db.pragma('busy_timeout = 5000');
    const now = new Date().toISOString();
    const category = (db.prepare('SELECT id FROM categories ORDER BY position LIMIT 1').get() as { id: string }).id;
    const civilizationId = (name: string) => (db.prepare('SELECT id FROM civilizations WHERE name = ?').get(name) as { id: string }).id;
    const insert = db.prepare(`INSERT INTO articles (id, status, author_id, author_name, title, summary, body, release_date,
        location, category_id, civilization_id, suggested_level, security_level, pinned, announce, published_at, version,
        cover_url, cover_alt, created_at, updated_at)
      VALUES (@id, @status, @authorId, @authorName, @title, @summary, @body, @releaseDate, @location, @category, @civilization,
        @level, @securityLevel, @pinned, 0, @publishedAt, 1, @coverUrl, @coverAlt, @now, @now)`);
    const search = db.prepare('INSERT INTO articles_fts (article_id, title, summary, body, location) VALUES (?, ?, ?, ?, ?)');
    // Only one article is ever pinned (the articles_pinned index): a pinned test article replaces the one before it,
    // as the Pin action does.
    const unpin = db.prepare('UPDATE articles SET pinned = 0 WHERE pinned = 1');
    return db.transaction(() => articles.map((article) => {
      if (article.pinned) unpin.run();
      const id = randomUUID();
      const published = (article.status ?? 'published') === 'published';
      const row = {
        id, now, category, authorId: article.authorId ?? null, status: article.status ?? 'published', authorName: article.authorName ?? 'E2E Reporter',
        title: article.title, summary: article.summary ?? '', body: article.body ?? `The body of ${article.title}.`,
        releaseDate: article.releaseDate, location: article.location ?? '', level: article.level ?? 0,
        civilization: article.civilization ? civilizationId(article.civilization) : null,
        securityLevel: published ? article.level ?? 0 : null, pinned: article.pinned ? 1 : 0, publishedAt: published ? now : null,
        coverUrl: article.cover?.url ?? '', coverAlt: article.cover?.alt ?? '',
      };
      insert.run(row);
      search.run(id, row.title, row.summary, row.body, row.location);
      return id;
    }))();
  } finally {
    db.close();
  }
}

/** The UTC date `days` days before today, as `YYYY-MM-DD`. */
export function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

/** Deletes seeded articles again, with their search entries, so later tests never see them. */
export function deleteArticles(ids: string[]): void {
  const db = new Database(databaseFile());
  try {
    db.pragma('busy_timeout = 5000');
    db.transaction(() => {
      for (const id of ids) {
        db.prepare('DELETE FROM articles_fts WHERE article_id = ?').run(id);
        db.prepare('DELETE FROM article_events WHERE article_id = ?').run(id);
        db.prepare('DELETE FROM articles WHERE id = ?').run(id);
      }
    })();
  } finally {
    db.close();
  }
}

/** The ID of the first category, the one `seedArticles()` writes into. */
export function firstCategory(): { id: string; name: string } {
  const db = new Database(databaseFile(), { readonly: true });
  try {
    return db.prepare('SELECT id, name FROM categories ORDER BY position LIMIT 1').get() as { id: string; name: string };
  } finally {
    db.close();
  }
}
