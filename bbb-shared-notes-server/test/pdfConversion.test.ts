import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConversionLimitExceededError,
  conversionSocketError,
  convertThroughSocket,
} from '../src/express/handlers/exportDocumentToPdf.ts';
import { conversionTimeoutSeconds } from '../docker/conversion-timeout.js';

async function withSocket(
  handle: (socket: net.Socket) => void,
  run: (path: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'notes-pdf-'));
  const socketPath = join(dir, 'conversion.sock');
  const connections = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.resume();
    handle(socket);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await run(socketPath);
  } finally {
    for (const socket of connections) socket.destroy();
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
