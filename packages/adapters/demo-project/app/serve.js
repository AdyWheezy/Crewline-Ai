import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const root = import.meta.dirname;
const port = Number(process.env.PORT ?? 5050);
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = normalize(join(root, pathname === '/' ? 'index.html' : pathname));
  const type = types[extname(file)];
  if (!type || !file.startsWith(root + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    response.writeHead(404).end('Not found');
    return;
  }
  response.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  createReadStream(file).pipe(response);
}).listen(port, '127.0.0.1', () => console.log(`Todo is at http://localhost:${port}`));
