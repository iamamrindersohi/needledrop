#!/usr/bin/env node
// Interactive setup: writes config/player.json and config/access.json (password, hosts, share link).
//
//   npm run setup                    first-time setup, or change anything (keeps what you do not change)
//   npm run setup -- --share         make a new share link (the old one stops working)
//   npm run setup -- --revoke-share  turn share links off
//   npm run setup -- --logout-all    sign every device out (new session key)
//
// Non-interactive (scripts, CI): NEEDLEDROP_PASSWORD=... npm run setup -- --yes
// Only a salted PBKDF2 hash of the password is stored. config/ is git-ignored: never commit it.
import {createHash, pbkdf2Sync, randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync} from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const root = import.meta.dirname;
const configDir = path.join(root, 'config');
const playerPath = process.env.NEEDLEDROP_CONFIG || process.env.TURNTABLE_CONFIG || path.join(configDir, 'player.json');
const accessPath = process.env.NEEDLEDROP_ACCESS_CONFIG || process.env.TURNTABLE_ACCESS_CONFIG || path.join(configDir, 'access.json');
const args = new Set(process.argv.slice(2));
const auto = args.has('--yes');

const load = file => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const player = load(playerPath) || {};
const access = load(accessPath) || {};
const firstRun = !access.passwordHash;

function save(file, value) {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
}

const rl = readline.createInterface({input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY});
const ask = (question, fallback = '') =>
  auto ? Promise.resolve(fallback) : new Promise(resolve => rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `, a => resolve(a.trim() || fallback)));

// Read a password without echoing it (readline prints nothing while _writeToOutput is muted).
function askHidden(question) {
  if (!process.stdin.isTTY) return ask(question);
  return new Promise(resolve => {
    process.stdout.write(question + ': ');
    rl._writeToOutput = () => {};
    rl.question('', answer => {
      delete rl._writeToOutput;
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const yes = async (question, fallback) => /^y/i.test(await ask(`${question} (y/n)`, fallback ? 'y' : 'n'));

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return {passwordSalt: salt, passwordHash: pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex')};
}

function newShareLink() {
  const token = randomBytes(32).toString('base64url');
  access.shareKeyHash = createHash('sha256').update(token).digest('hex');
  return token;
}

function printShareLink(token) {
  const host = (access.hosts || [])[0];
  console.log('\nShare link (shown only now; anyone with it can listen, no password):');
  console.log(host ? `  https://${host}/listen/${token}` : `  https://<your-address>/listen/${token}`);
}

let shareToken = null;
if (args.has('--share') || args.has('--revoke-share') || args.has('--logout-all')) {
  if (firstRun) {
    console.error('Run "npm run setup" first.');
    process.exit(1);
  }
  if (args.has('--share')) shareToken = newShareLink();
  if (args.has('--revoke-share')) {
    delete access.shareKeyHash;
    console.log('Share links are off.');
  }
  if (args.has('--logout-all')) {
    access.sessionKey = randomBytes(32).toString('hex');
    console.log('Every device is signed out.');
  }
} else {
  console.log(firstRun ? '\nNeedleDrop setup. Press Enter to keep the value in [brackets].\n' : '\nUpdate settings. Press Enter to keep the value in [brackets].\n');

  const siteName = await ask('Site name (shown in the header and on the home screen)', player.siteName || access.siteName || 'NeedleDrop');
  player.siteName = siteName;
  access.siteName = siteName;
  access.tagline = await ask('Sign-in page tagline', access.tagline || 'Your private music library.');

  const change = firstRun || (await yes('Change the password?', false));
  if (change) {
    let password = process.env.NEEDLEDROP_PASSWORD || process.env.TURNTABLE_PASSWORD || '';
    if (auto && password.length < 8) {
      console.error('With --yes, set NEEDLEDROP_PASSWORD (8+ characters).');
      process.exit(1);
    }
    while (!password) {
      const first = await askHidden('Password (8+ characters)');
      if (first.length < 8) {
        console.log('  Too short.');
        continue;
      }
      if ((await askHidden('Repeat password')) !== first) {
        console.log('  Did not match, try again.');
        continue;
      }
      password = first;
    }
    Object.assign(access, hashPassword(password));
  }

  console.log('\nWeb addresses this site answers on, e.g. music.example.com, or my-server.tailnet.ts.net:8445');
  const hosts = await ask('Addresses (comma separated)', (access.hosts || []).join(', '));
  access.hosts = hosts.split(',').map(h => h.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  access.allowQuickTunnel = await yes('Allow temporary *.trycloudflare.com addresses (quick tunnel)?', Boolean(access.allowQuickTunnel));

  if (await yes(access.shareKeyHash ? 'Make a new share link (the old one stops working)?' : 'Make a share link (listen without the password)?', false)) {
    shareToken = newShareLink();
  }
}

access.sessionKey ||= randomBytes(32).toString('hex');
access.playerPort = access.playerPort || player.port || 4680;
access.accessPort = access.accessPort || 4690;
player.port = access.playerPort;
player.musicDir ||= 'music';
player.dataDir ||= 'data';

save(playerPath, player);
save(accessPath, access);
rl.close();

console.log(`\nSaved ${path.relative(root, playerPath)} and ${path.relative(root, accessPath)} (keep these private).`);
if (shareToken) printShareLink(shareToken);
if (firstRun) console.log('\nNext: put music in music/<Artist>/<Album>/, then run "npm run build" and "npm start".');
