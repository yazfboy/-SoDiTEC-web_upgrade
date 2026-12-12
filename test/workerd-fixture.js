import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TOKEN } from './fixture.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const migration = join(root, 'migrations', '0001_submissions.sql');
const exec = promisify(execFile);

async function freePort() {
  const socket = createServer();
  try {
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    return socket.address().port;
  } finally {
    socket.close();
  }
}

export async function workerdFixture(direct = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'soditec-workerd-'));
  const configFile = join(dataDir, 'wrangler.json');
  const state = join(dataDir, 'state');
  const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false',
    WRANGLER_LOG_PATH: join(dataDir, 'wrangler.log'), FORCE_COLOR: '0' };
  let child;
  let exited;
  let shutdown;

  async function wrangler(args) {
    const { stdout } = await exec(process.execPath, [cli, ...args, '--config', configFile], {
      cwd: root, env, timeout: 30000, maxBuffer: 8 * 1024 * 1024
    });
    return stdout;
  }
  function stop() {
    shutdown ??= (async () => {
      if (!child) return;
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          await exec('taskkill.exe', ['/PID', String(child.pid), '/T', '/F']).catch(() => child.kill());
        } else child.kill('SIGTERM');
      }
      await exited;
    })();
    return shutdown;
  }
  async function dispose() {
    try {
      await stop();
    } finally {
      await rm(dataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    }
  }
  try {
    const config = JSON.parse(await readFile(join(root, 'wrangler.example.jsonc'), 'utf8'));
    config.main = join(root, config.main);
    config.assets.directory = join(root, config.assets.directory);
    config.vars = { ADMIN_TOKEN: TOKEN, SODITEC_MEASURE: '1' };
    config.send_metrics = false;
    if (direct) {
      delete config.durable_objects;
      delete config.migrations;
    }
    await writeFile(configFile, JSON.stringify(config));
    const local = ['--local', '--persist-to', state, '--json'];
    for (const { binding } of config.d1_databases) {
      await wrangler(['d1', 'execute', binding, '--file', migration, ...local]);
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [cli, 'dev', '--local', '--persist-to', state, '--port', String(port),
      '--ip', '127.0.0.1', '--log-level', 'error', '--config', configFile],
    { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    exited = once(child, 'exit');
    let output = '';
    child.once('exit', (code, signal) => {
      if (!shutdown) console.error(`Workerd đã thoát giữa bài đo (${code ?? signal}):\n${output}`);
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => {
      output = (output + chunk).slice(-3000);
    });
    let ready = false;
    for (let attempt = 0; attempt < 50 && child.exitCode === null; attempt++) {
      const response = await fetch(origin + '/exam.json', { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (response?.ok) {
        await response.arrayBuffer();
        ready = true;
        break;
      }
      await delay(250);
    }
    if (!ready) throw new Error('Workerd chưa sẵn sàng.\n' + output);
    async function readDb() {
      await stop();
      const results = [];
      for (const { binding } of config.d1_databases) {
        const stdout = await wrangler(['d1', 'execute', binding, '--command', 'SELECT * FROM submissions', ...local]);
        const [result] = JSON.parse(stdout);
        if (!result?.success) throw new Error(`Không đọc được D1 local ${binding}.`);
        results.push(result);
      }
      return {
        rows: results.flatMap((result, shard) => result.results.map((row) => ({ ...row, shard }))),
        logicalBytes: results.reduce((sum, result) => sum + (result.meta?.size_after ?? 0), 0) || null
      };
    }
    return { origin, readDb, dispose, dropped: new Map(), dropAtClient: true };
  } catch (error) {
    await dispose();
    throw error;
  }
}
