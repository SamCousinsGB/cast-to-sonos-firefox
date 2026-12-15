#!/usr/bin/env node
/**
 * Firefox Native Messaging Host for Cast to Sonos.
 * Supports persistent `browser.runtime.connectNative()` connections:
 * - If the local Sonos bridge is already running (e.g. via Windows Startup),
 *   replies immediately without starting a duplicate instance.
 * - Otherwise starts the bridge IN-PROCESS inside this native host so Windows
 *   Job Objects never kill a detached child process when the reply is sent.
 */
import { createBridgeServer, DEFAULT_PORT } from './server.js';

const PORT = Number(process.env.CAST_SONOS_PORT || DEFAULT_PORT);
let hostedBridge = null;

function writeMessage(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

async function isBridgeRunning() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureBridgeRunning() {
  if (hostedBridge || (await isBridgeRunning())) {
    return { ok: true, alreadyRunning: true, port: PORT };
  }

  try {
    // Redirect console.log to stderr because stdout is strictly reserved for Native Messaging binary frames!
    console.log = (...args) => console.error(...args);
    const bridge = createBridgeServer({ port: PORT });
    await bridge.start();
    hostedBridge = bridge;
    return { ok: true, started: true, inProcess: true, port: PORT };
  } catch (err) {
    if (err?.code === 'EADDRINUSE' && (await isBridgeRunning())) {
      return { ok: true, alreadyRunning: true, port: PORT };
    }
    return { ok: false, error: err?.message || 'Failed to start local Sonos bridge.' };
  }
}

process.on('uncaughtException', (err) => {
  console.error('[NativeHost] Uncaught exception:', err?.stack || err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[NativeHost] Unhandled rejection:', reason?.stack || reason);
});

let inputBuffer = Buffer.alloc(0);

process.stdin.on('data', async (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);

  while (inputBuffer.length >= 4) {
    const msgLen = inputBuffer.readUInt32LE(0);
    if (inputBuffer.length < 4 + msgLen) break;

    const payload = inputBuffer.subarray(4, 4 + msgLen).toString('utf8');
    inputBuffer = inputBuffer.subarray(4 + msgLen);

    try {
      const msg = JSON.parse(payload);
      if (msg.command === 'ensure_running' || msg.command === 'ping') {
        const result = await ensureBridgeRunning();
        writeMessage(result);
      } else {
        writeMessage({ ok: false, error: `Unknown command: ${msg.command}` });
      }
    } catch (err) {
      writeMessage({ ok: false, error: err.message });
    }
  }
});

process.stdin.on('end', () => {
  if (hostedBridge) {
    hostedBridge.stop().finally(() => process.exit(0));
  } else {
    process.exit(0);
  }
});
