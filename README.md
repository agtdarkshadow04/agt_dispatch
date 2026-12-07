# AGT Dispatch

> **AI Disclosure:** This software is being created using generative AI.

AGT Dispatch is a self-hosted community news feed for the Alliance of Galactic Travellers (AGT) and affiliated
communities in No Man's Sky. Members write articles, Editors review and approve them, and readers see the news
newest first, each article at the reader's AGT security level.

> **Status: planning.** There is no code yet. See the [development plan](docs/PLAN.md).

Planned for 1.0:

- A front page with the last 60 days of news as a table, with Earth and AGT dates, and older articles page by page.
- Members with local accounts or AGT sign-in through AGT IAM; roles Reader, Reporter, Editor and Chief Editor;
  security levels 0–5.
- Writing with a plain/visual Markdown editor, review and approval, scheduled release dates, image uploads.
- Search, author pages, statistics, an Atom feed and share links.
- Optional Discord announcements and editor notifications, and an embeddable headline list for other AGT websites.
- Runs completely locally with Docker Compose or as a systemd service; no cloud services and no CDNs.

It follows the [AGT Web Application Specification](docs/agt-webapp-spec.md) v8.0.0.

## License

[MIT](LICENSE)
