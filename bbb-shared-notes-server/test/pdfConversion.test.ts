import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConversionLimitExceededError,
  conversionSocketError,
  convertThroughSocket,
} from '../src/express/handlers/exportDocumentToPdf.ts';
import { conversionTimeoutSeconds } from '../docker/conversion-timeout.js';
import config from '../src/config/index.ts';
import hocuspocus from '../src/hocuspocus/index.ts';
import { documentApi } from '../src/express/rest-api.ts';
import * as Y from 'yjs';
import { closePublisher } from '../src/redis/publisher.ts';

after(closePublisher);

async function withSocket(
  handle: (socket: net.Socket) => void,
  run: (path: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'notes-pdf-'));
  const socketPath = join(dir, 'conversion.sock');
  const connections = new Set<net.Socket>();
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.resume();
    handle(socket);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await run(socketPath);
  } finally {
    await Promise.all([...connections].map((socket) => new Promise<void>((resolve) => {
      if (socket.destroyed) {
        resolve();
        return;
      }
      socket.once('close', () => resolve());
      socket.destroy();
    })));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

test('PDF conversion accepts only a complete PDF', async () => {
  await withSocket(
    (socket) => socket.on('end', () => socket.end('%PDF-1.4\nbody\n%%EOF')),
    async (socketPath) => {
      const pdf = await convertThroughSocket(socketPath, '<html></html>', 1000);
      assert.match(pdf.toString(), /^%PDF-/);
    },
  );
});

for (const [name, reply] of [
  ['empty reply', ''],
  ['truncated PDF', '%PDF-1.4\nbody'],
] as const) {
  test(`PDF conversion maps ${name} to the limit error`, async () => {
    await withSocket(
      (socket) => socket.on('end', () => socket.end(reply)),
      async (socketPath) => assert.rejects(
        convertThroughSocket(socketPath, '<html></html>', 1000),
        ConversionLimitExceededError,
      ),
    );
  });
}

test('PDF conversion maps a socket timeout to the limit error', async () => {
  await withSocket(
    () => {},
    async (socketPath) => assert.rejects(
      convertThroughSocket(socketPath, '<html></html>', 20),
      ConversionLimitExceededError,
    ),
  );
});

test('PDF conversion maps a converter socket reset to the limit error', async () => {
  const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  assert.ok(conversionSocketError(reset) instanceof ConversionLimitExceededError);
});

test('the Docker listener accepts only a positive integer timeout', () => {
  assert.equal(conversionTimeoutSeconds(undefined), '30');
  assert.equal(conversionTimeoutSeconds('45'), '45');
  for (const value of ['0', '-1', '1.5', 'invalid']) {
    const warnings: string[] = [];
    assert.equal(conversionTimeoutSeconds(value, (message) => warnings.push(message)), '30');
    assert.equal(warnings.length, 1);
  }
});

test('the Dockerfile copies every relative module imported by the conversion listener', () => {
  const listener = readFileSync(new URL('../docker/bbb-shared-notes-conversion.js', import.meta.url), 'utf8');
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  const relativeImports = [...listener.matchAll(/from ['"]\.\/(.+?)['"]/g)].map((match) => match[1]);
  assert.ok(relativeImports.length > 0);
  for (const importedFile of relativeImports) {
    assert.match(
      dockerfile,
      new RegExp(`^COPY\\s+[^\\n]*docker/${importedFile.replaceAll('.', '\\.')}(?:\\s|$)`, 'm'),
      `Dockerfile does not copy ${importedFile}`,
    );
  }
});

type RouteResult = {
  statusCode: number;
  contentType?: string;
  body?: unknown;
};

async function exportPdfThroughRoute(socketPath: string, timeoutSeconds = 30): Promise<RouteResult> {
  const originalConnection = hocuspocus.openDirectConnection;
  const originalSocket = config.commandExecution.conversionSocket;
  const originalTimeout = config.commandExecution.timeout;
  const doc = new Y.Doc();
  // The route needs a real Yjs document, but an empty one is enough to exercise
  // the PDF conversion boundary without involving persistence.
  hocuspocus.openDirectConnection = async () => ({
    document: doc,
    disconnect: async () => {},
  }) as Awaited<ReturnType<typeof hocuspocus.openDirectConnection>>;
  config.commandExecution.conversionSocket = socketPath;
  config.commandExecution.timeout = timeoutSeconds;

  const result: RouteResult = { statusCode: 200 };
  const response = {
    status(code: number) {
      result.statusCode = code;
      return this;
    },
    type(value: string) {
      result.contentType = value;
      return this;
    },
    setHeader(name: string, value: unknown) {
      if (name.toLowerCase() === 'content-type') result.contentType = String(value);
      return this;
    },
    send(value: unknown) {
      result.body = value;
      return this;
    },
  };

  try {
    await documentApi.export(
      { params: { documentName: 'bn-document__meeting-1', format: 'pdf' }, headers: {} } as never,
      response as never,
      (() => {}) as never,
    );
    return result;
  } finally {
    hocuspocus.openDirectConnection = originalConnection;
    config.commandExecution.conversionSocket = originalSocket;
    config.commandExecution.timeout = originalTimeout;
    doc.destroy();
  }
}

for (const [name, reply] of [
  ['no bytes', ''],
  ['a truncated PDF', '%PDF-1.4\nbody'],
] as const) {
  test(`the PDF export route reports the converter limit when the socket returns ${name}`, async () => {
    let attempts = 0;
    await withSocket(
      (socket) => {
        attempts += 1;
        socket.on('end', () => socket.end(reply));
      },
      async (socketPath) => {
        const result = await exportPdfThroughRoute(socketPath);
        assert.equal(result.statusCode, 500);
        assert.match(String(result.body), /The document exceeds the memory or time limit of the PDF converter/);
        assert.equal(result.contentType, 'text/plain');
        assert.equal(Buffer.isBuffer(result.body), false);
      },
    );
    assert.equal(attempts, 1);
  });
}

test('the PDF export route reports the converter limit when the socket never answers', async () => {
  let attempts = 0;
  await withSocket(
    () => {
      attempts += 1;
    },
    async (socketPath) => {
      const result = await exportPdfThroughRoute(socketPath, -4.98);
      assert.equal(result.statusCode, 500);
      assert.match(String(result.body), /The document exceeds the memory or time limit of the PDF converter/);
      assert.equal(result.contentType, 'text/plain');
      assert.equal(Buffer.isBuffer(result.body), false);
    },
  );
  assert.equal(attempts, 1);
});

test('the PDF export route keeps the generic error for a missing converter socket', async () => {
  const missingSocket = join(tmpdir(), `missing-notes-converter-${process.pid}.sock`);
  const result = await exportPdfThroughRoute(missingSocket);
  assert.equal(result.statusCode, 500);
  assert.match(String(result.body), /Failed to export document/);
  assert.doesNotMatch(String(result.body), /memory or time limit/);
  assert.equal(result.contentType, 'text/plain');
  assert.equal(Buffer.isBuffer(result.body), false);
});
