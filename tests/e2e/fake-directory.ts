import { readFileSync } from 'node:fs';
import http from 'node:http';

/**
 * A stand-in for the AGT civilization directory (spec FET-7), started by `playwright.config.ts` next to the app so the
 * browser tests sync the civilization list without reaching the real directory (SEC-14). `GET /civilizations.csv`
 * answers the fixture cut of the real directory, as it serves it; `POST /fail` makes it answer 500 until
 * `POST /recover`. Run directly by Node, which strips the types.
 */

const port = Number(process.env.FAKE_DIRECTORY_PORT ?? 4184);
const csv = readFileSync('tests/fixtures/civilizations/civilizations.csv');
let failing = false;

const server = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') return response.writeHead(200).end('ok');
  if (request.method === 'POST' && (request.url === '/fail' || request.url === '/recover')) {
    failing = request.url === '/fail';
    return response.writeHead(204).end();
  }
  if (request.method === 'GET' && request.url === '/civilizations.csv') {
    if (failing) return response.writeHead(500, { 'content-type': 'text/plain' }).end('down');
    return response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(csv);
  }
  response.writeHead(404).end();
});

server.listen(port, '127.0.0.1');
