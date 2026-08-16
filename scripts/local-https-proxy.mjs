/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * This proxy handles HTTP requests only; WebSocket upgrade events are not
 * forwarded because the authz matrix does not require them.
 */

import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';

function parseArgs(argv) {
  const options = {
    key: undefined,
    cert: undefined,
    targetHost: '127.0.0.1',
    targetPort: 3000,
    listenHost: '127.0.0.1',
    listenPort: 3443,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument?.startsWith('--')) {
      throw new Error(`Unexpected argument: ${argument ?? '<missing>'}`);
    }
    const key = argument.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    if (!(key in options)) {
      throw new Error(`Unknown argument: --${key}`);
    }
    if (key.endsWith('Port')) {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid port for --${key}: ${value}`);
      }
      options[key] = port;
    } else {
      options[key] = value;
    }
    index += 1;
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (!options.key || !options.cert) {
  throw new Error('--key and --cert are required');
}

const server = https.createServer(
  {
    key: readFileSync(options.key),
    cert: readFileSync(options.cert),
  },
  (request, response) => {
    const upstream = http.request(
      {
        hostname: options.targetHost,
        port: options.targetPort,
        path: request.url,
        method: request.method,
        headers: {
          ...request.headers,
          'x-forwarded-for': [
            request.headers['x-forwarded-for'],
            request.socket.remoteAddress,
          ]
            .filter(Boolean)
            .join(', '),
          'x-forwarded-host': request.headers.host,
          'x-forwarded-proto': 'https',
        },
      },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.statusMessage,
          upstreamResponse.headers
        );
        upstreamResponse.pipe(response);
      }
    );
    upstream.on('error', (error) => {
      if (!response.headersSent) response.writeHead(502);
      response.end('Bad Gateway');
      console.error(`HTTPS proxy target error: ${error.message}`);
    });
    request.pipe(upstream);
  }
);

server.listen(options.listenPort, options.listenHost, () => {
  console.log(
    `HTTPS proxy listening on https://${options.listenHost}:${options.listenPort} ` +
      `and forwarding to http://${options.targetHost}:${options.targetPort}`
  );
});
