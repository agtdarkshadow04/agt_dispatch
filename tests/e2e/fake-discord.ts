import http from 'node:http';

/**
 * A stand-in for a Discord webhook (spec DSC-7), started by `playwright.config.ts` next to the app so the browser tests
 * send Discord messages without reaching Discord (SEC-14). `POST /api/webhooks/<id>/<token>` takes a message and
 * answers 204, as Discord does; `GET /messages` returns what it took, for the tests to check. Run directly by Node,
 * which strips the types.
 */

const port = Number(process.env.FAKE_DISCORD_PORT ?? 4183);
const messages: unknown[] = [];

function send(response: http.ServerResponse, status: number, body?: unknown) {
  if (body === undefined) return response.writeHead(status).end();
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

const server = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') return send(response, 200, { status: 'ok' });
  if (request.method === 'GET' && request.url === '/messages') return send(response, 200, messages);
  if (request.method !== 'POST' || !/^\/api\/webhooks\/\d+\/[\w-]+$/.test(request.url ?? '')) return send(response, 404, { message: 'Unknown Webhook', code: 10015 });
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    messages.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    send(response, 204);
  });
});

server.listen(port, '127.0.0.1');
