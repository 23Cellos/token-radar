// A token-radar-01 entry (Node 22, standard library only).
//
// The program reads the sealed snapshot from /input/snapshot.json (or
// --input <file|dir>), scores every pre-token protocol with the model in
// lib/model.ts, writes the ranked board to /output/board.json, and copies this
// repository's dashboard/ and screenshots/ to /output. Last, it writes
// /output/dossier.json, the summary the judge reads, with the vendored
// make.fun library.
//
// The dashboard is a static page, no framework and no network: dashboard/index.html,
// dashboard/app.css and dashboard/app.js read /output/data.js, which this program
// writes from the same board. A starting point, not a winner: it covers the
// watchlist, states the model and gives every protocol a farm plan.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
//
// What this wrapper guarantees:
//
//   * the input is read and validated before anything is written;
//   * the dashboard and screenshots are checked and staged in a temporary
//     directory, and dossier.json is built there, before the output is touched;
//   * a run replaces only /output/dashboard, /output/screenshots, board.json,
//     data.js and dossier.json, never the input and never an unsafe output path;
//   * a bad snapshot, a missing asset or a refused dossier exits non-zero with a
//     one-line message, not a stack trace (--debug prints the stack).
//
// Flags: --input <file|dir>, --output <dir>, --strict-early, --check, --debug,
// --help. Exit codes: 0 success, 1 model/output failure, 2 usage/input failure.

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL, MODEL_VERSION, SnapshotError, boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import type { Snapshot } from './lib/model.ts';
import { DossierError, PLAIN_NAME, buildDossier } from './vendor/makefun-board.ts';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));

/** The scorer's own caps (reference/gate.json): the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const MAX_SNAPSHOT_MIB = 100;
const MAX_SNAPSHOT_BYTES = MAX_SNAPSHOT_MIB * 1024 * 1024;
const SCREENSHOT_CAPS = { max: 4, min: 3, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/** A failure this program reports in one line. */
class EntryError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.name = 'EntryError';
    this.code = code;
  }
}

/** Parsed command line. */
interface Options {
  input: string;
  output: string;
  strictEarly: boolean;
  check: boolean;
  help: boolean;
  debug: boolean;
}

function usage(): string {
  return [
    `Token Radar (${MODEL_VERSION}): rank pre-token protocols by implied launch value.`,
    '',
    'Usage: node main.ts [options]',
    '',
    'Options:',
    '  --input <file|dir>   snapshot.json or the directory holding it (default /input)',
    '  --output <dir>       where board.json, data.js, dashboard/, screenshots/ and dossier.json go',
    '                       (default: MAKEFUN_OUTPUT_DIR, else /output)',
    '  --strict-early       also exclude bridges, liquid staking/restaking, wrapped/staked and',
    '                       exchange products from the early radar (default: the wider radar-2 set)',
    '  --check              validate the snapshot, model, assets and dossier; write nothing',
    '  --debug              print a stack trace when a run fails',
    '  -h, --help           print this help',
    '',
    'Environment:',
    '  MAKEFUN_OUTPUT_DIR   the output directory when --output is absent',
    '  TOKEN_RADAR_DEBUG=1  same as --debug',
    '',
    'Exit codes: 0 success, 1 model/output failure, 2 usage/input failure.',
  ].join('\n');
}

/** --name value, --name=value, and boolean --flag/--flag=false out of the arguments. */
function parseArgs(argv: string[]): Options {
  const opts: Options = {
    input: '/input',
    output: process.env.MAKEFUN_OUTPUT_DIR?.trim() || '/output',
    strictEarly: false,
    check: false,
    help: false,
    debug: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new EntryError(`unexpected argument ${arg}; run with --help for usage`, 2);
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (name === 'strict-early' || name === 'check' || name === 'debug') {
      let on = true;
      if (inline !== undefined) {
        if (inline === 'true' || inline === '1') on = true;
        else if (inline === 'false' || inline === '0') on = false;
        else throw new EntryError(`--${name} takes true or false, not ${JSON.stringify(inline)}`, 2);
      }
      if (name === 'strict-early') opts.strictEarly = on;
      else if (name === 'check') opts.check = on;
      else opts.debug = on;
      continue;
    }
    if (name === 'input' || name === 'output') {
      let value = inline;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) throw new EntryError(`--${name} needs a value; run with --help for usage`, 2);
        value = next;
        i++;
      }
      if (value.length === 0) throw new EntryError(`--${name} needs a non-empty value`, 2);
      if (name === 'input') opts.input = value;
      else opts.output = value;
      continue;
    }
    throw new EntryError(`unknown option --${name}; run with --help for usage`, 2);
  }
  return opts;
}

/** The snapshot file named by a file or directory argument. */
function resolveInput(input: string): string {
  const path = resolve(input);
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new EntryError(`no snapshot at ${path}: pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
  }
  if (st.isDirectory()) {
    const file = join(path, 'snapshot.json');
    if (!existsSync(file)) throw new EntryError(`no snapshot at ${file}: the directory has no snapshot.json`, 2);
    return file;
  }
  if (!st.isFile()) throw new EntryError(`snapshot input ${path} is not a regular file`, 2);
  return path;
}

/** A resolved path with symlinks in the nearest existing ancestor resolved too. */
function canonicalTarget(path: string): string {
  let cur = resolve(path);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  const real = realpathSync(cur);
  return tail.length > 0 ? join(real, ...tail) : real;
}

/** Whether `child` is `parent` or lives under it, after both are resolved. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Refuse an output path that could destroy the repository or the input. The run
 * replaces <output>/dashboard and <output>/screenshots, so the output must not
 * be the filesystem root, the repository, an ancestor of either, or the input
 * directory / its ancestors.
 */
function assertSafeOutput(output: string, inputFile: string): string {
  const target = canonicalTarget(output);
  if (target === parsePath(target).root) throw new EntryError(`--output cannot be the filesystem root`, 2);
  const repo = canonicalTarget(here);
  if (isWithin(target, repo)) throw new EntryError(`--output ${target} is the repository or one of its ancestors; choose a dedicated output directory`, 2);
  const dashboardDir = canonicalTarget(join(here, 'dashboard'));
  const screenshotsDir = canonicalTarget(join(here, 'screenshots'));
  if (target === dashboardDir || target === screenshotsDir) throw new EntryError(`--output ${target} is a source directory; choose a dedicated output directory`, 2);
  const inputDir = canonicalTarget(dirname(inputFile));
  if (isWithin(target, inputDir)) throw new EntryError(`--output ${target} is the input directory or one of its ancestors; choose a dedicated output directory`, 2);
  const home = process.env.HOME?.trim();
  if (home !== undefined && home.length > 0 && target === canonicalTarget(home)) {
    throw new EntryError(`--output cannot be the home directory; choose a dedicated output directory`, 2);
  }
  if (existsSync(target) && !statSync(target).isDirectory()) throw new EntryError(`--output ${target} is not a directory`, 2);
  return target;
}

/** One staged file, path relative to its copied directory. */
interface CopiedFile {
  path: string;
  size: number;
}

/**
 * Copy a directory tree into a staging directory, refusing symbolic links and
 * enforcing the dossier's file count and byte caps. Dot files and dot
 * directories are skipped, as the dossier skips them.
 */
function copyTree(from: string, to: string, label: string): CopiedFile[] {
  let st;
  try {
    st = lstatSync(from);
  } catch {
    throw new EntryError(`no ${label}/ directory: the page and its source are what the judge reads`, 1);
  }
  if (!st.isDirectory()) throw new EntryError(`${label}/ is not a directory`, 1);
  mkdirSync(to, { recursive: true });
  const files: CopiedFile[] = [];
  let bytes = 0;
  const walk = (src: string, dst: string, rel: string): void => {
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const srcPath = join(src, entry.name);
      const dstPath = join(dst, entry.name);
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      let entryStat;
      try {
        entryStat = lstatSync(srcPath);
      } catch {
        throw new EntryError(`${label}/${relPath} cannot be read`, 1);
      }
      if (entryStat.isSymbolicLink()) throw new EntryError(`${label}/${relPath} is a symbolic link; only regular files are copied`, 1);
      if (entryStat.isDirectory()) {
        walk(srcPath, dstPath, relPath);
        continue;
      }
      if (!entryStat.isFile()) throw new EntryError(`${label}/${relPath} is not a regular file`, 1);
      if (!PLAIN_NAME.test(entry.name)) {
        throw new EntryError(`${label}/${relPath}: a file's name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`, 1);
      }
      bytes += entryStat.size;
      files.push({ path: relPath, size: entryStat.size });
      if (files.length > DASHBOARD_CAPS.max_files) throw new EntryError(`${label}/ holds more than ${DASHBOARD_CAPS.max_files} files`, 1);
      if (bytes > DASHBOARD_CAPS.max_bytes) throw new EntryError(`${label}/'s files come to more than ${DASHBOARD_CAPS.max_bytes} bytes`, 1);
      copyFileSync(srcPath, dstPath);
    }
  };
  walk(from, to, '');
  return files;
}

/** Copy the screenshots after checking names, sizes and PNG/JPEG signatures. */
function copyScreenshots(from: string, to: string): CopiedFile[] {
  let st;
  try {
    st = lstatSync(from);
  } catch {
    throw new EntryError('no screenshots/ directory: hand in 3 images: the board, a detail view and a filtered view', 1);
  }
  if (!st.isDirectory()) throw new EntryError('screenshots/ is not a directory', 1);
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((name) => !name.startsWith('.'));
  if (names.length < SCREENSHOT_CAPS.min) {
    throw new EntryError(`screenshots/ holds ${names.length} image${names.length === 1 ? '' : 's'}: hand in at least 3, the board, a detail view and a filtered view`, 1);
  }
  if (names.length > SCREENSHOT_CAPS.max) {
    throw new EntryError(`screenshots/ holds ${names.length} files: hand in at most ${SCREENSHOT_CAPS.max}`, 1);
  }
  const files: CopiedFile[] = [];
  for (const name of names.sort()) {
    if (!IMAGE_NAME.test(name)) throw new EntryError(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`, 1);
    const srcPath = join(from, name);
    const entryStat = lstatSync(srcPath);
    if (entryStat.isSymbolicLink()) throw new EntryError(`screenshots/${name} is a symbolic link; only regular files are copied`, 1);
    if (!entryStat.isFile()) throw new EntryError(`screenshots/${name} is not a regular file`, 1);
    if (entryStat.size > SCREENSHOT_CAPS.max_bytes) {
      throw new EntryError(`screenshots/${name} is ${entryStat.size} bytes, over the ${SCREENSHOT_CAPS.max_bytes} a dossier reads`, 1);
    }
    const bytes = readFileSync(srcPath);
    const png = bytes.length >= PNG_MAGIC.length && PNG_MAGIC.every((b, i) => bytes[i] === b);
    const jpeg = bytes.length >= JPEG_MAGIC.length && JPEG_MAGIC.every((b, i) => bytes[i] === b);
    if (!png && !jpeg) throw new EntryError(`screenshots/${name} is neither a PNG nor a JPEG`, 1);
    copyFileSync(srcPath, join(to, name));
    files.push({ path: name, size: entryStat.size });
  }
  return files;
}

/** Replace one final file with a staged file in the same directory. */
function publishFile(stage: string, out: string, name: string): void {
  const target = join(out, name);
  rmSync(target, { force: true });
  renameSync(join(stage, name), target);
}

/** The optional note about sealed-snapshot placeholders and pool records. */
function quirkLine(snapshot: Snapshot): string {
  const q = snapshot.quirks;
  if (!q) return '';
  const notes: string[] = [];
  if (q.nonpositive_mcap > 0) notes.push(`${q.nonpositive_mcap} non-positive market caps read as no market cap`);
  if (q.versioned_pretoken > 0) notes.push(`${q.versioned_pretoken} versioned pre-token pools excluded from the early radar`);
  if (q.symbol_only_no_mcap > 0) notes.push(`${q.symbol_only_no_mcap} symbol-only records without a market cap kept out of live peers`);
  return notes.length > 0 ? `token radar: note: ${notes.join('; ')}\n` : '';
}

/** Build the one-line report. */
function report(snapshot: Snapshot, board: unknown[], radar: { early_size: number; live_size: number; size_curve: { intercept: number; slope: number; peer_count: number } | null; model: { base_multiple: number } }, opts: Options, dashboardFiles: number, screenshots: number, out: string): string {
  const curve = radar.size_curve !== null
    ? `size curve ${radar.size_curve.intercept.toFixed(2)} / ${radar.size_curve.slope.toFixed(2)} over ${radar.size_curve.peer_count} peers`
    : `flat ${radar.model.base_multiple} multiple (too few peers for a curve)`;
  const head = `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside${opts.strictEarly ? '; strict early filter' : ''})\n` +
    `token radar: ${curve}\n` +
    quirkLine(snapshot);
  if (opts.check) return `${head}token radar: check passed; nothing written (${dashboardFiles} dashboard files, ${screenshots} screenshots)\n`;
  return `${head}token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashboardFiles} files), ${join(out, 'screenshots')} (${screenshots} images) and ${join(out, 'dossier.json')}\n`;
}

function run(): void {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const inputFile = resolveInput(opts.input);
  let inputSize: number;
  try {
    inputSize = statSync(inputFile).size;
  } catch (err) {
    throw new EntryError(`cannot read ${inputFile}: ${err instanceof Error ? err.message : String(err)}`, 2);
  }
  if (inputSize > MAX_SNAPSHOT_BYTES) {
    throw new EntryError(`snapshot ${inputFile} is ${inputSize} bytes, over the ${MAX_SNAPSHOT_MIB} MiB intake cap`, 2);
  }
  let text: string;
  try {
    text = readFileSync(inputFile, 'utf8');
  } catch (err) {
    throw new EntryError(`cannot read ${inputFile}: ${err instanceof Error ? err.message : String(err)}`, 2);
  }

  let snapshot;
  try {
    snapshot = parseSnapshot(text);
  } catch (err) {
    if (err instanceof SnapshotError) throw new EntryError(err.message, 2);
    throw err;
  }

  let built;
  try {
    built = buildRadar(snapshot, MODEL, { strict_early: opts.strictEarly });
  } catch (err) {
    if (err instanceof SnapshotError) throw new EntryError(err.message, 2);
    throw err;
  }
  const issue = boardIssue(built.board, snapshot);
  if (issue !== null) throw new EntryError(`the model wrote a board the gate refuses: ${issue}`, 1);

  let out = canonicalTarget(opts.output);
  if (!opts.check) out = assertSafeOutput(out, inputFile);

  const stage = opts.check
    ? mkdtempSync(join(tmpdir(), 'token-radar-'))
    : (() => {
        try {
          mkdirSync(out, { recursive: true });
          return mkdtempSync(join(out, '.token-radar-'));
        } catch (err) {
          throw new EntryError(`cannot create output directory ${out}: ${err instanceof Error ? err.message : String(err)}`, 1);
        }
      })();

  try {
    const dashboardFiles = copyTree(join(here, 'dashboard'), join(stage, 'dashboard'), 'dashboard');
    for (const required of ['index.html', 'app.js', 'app.css']) {
      if (!dashboardFiles.some((f) => f.path === required)) throw new EntryError(`dashboard/ is missing ${required}`, 1);
    }
    const shots = copyScreenshots(join(here, 'screenshots'), join(stage, 'screenshots'));

    const boardText = `${JSON.stringify({ rows: built.board })}\n`;
    const dataText = dataScript(built.radar);
    writeFileSync(join(stage, 'board.json'), boardText);
    writeFileSync(join(stage, 'data.js'), dataText);

    let dossier;
    try {
      dossier = buildDossier(stage, {
        text_max_bytes: TEXT_MAX_BYTES,
        screenshots: { max: SCREENSHOT_CAPS.max, max_bytes: SCREENSHOT_CAPS.max_bytes },
        dashboard: DASHBOARD_CAPS,
      });
    } catch (err) {
      if (err instanceof DossierError) throw new EntryError(err.message, 1);
      throw err;
    }
    writeFileSync(join(stage, 'dossier.json'), dossier);

    if (!opts.check) {
      // Publish only after every input, asset and dossier check has passed. The stage lives inside
      // the output directory, so the directory moves are renames on one filesystem.
      try {
        rmSync(join(out, 'dashboard'), { recursive: true, force: true });
        rmSync(join(out, 'screenshots'), { recursive: true, force: true });
        renameSync(join(stage, 'dashboard'), join(out, 'dashboard'));
        renameSync(join(stage, 'screenshots'), join(out, 'screenshots'));
        publishFile(stage, out, 'board.json');
        publishFile(stage, out, 'data.js');
        publishFile(stage, out, 'dossier.json');
      } catch (err) {
        throw new EntryError(`cannot publish to ${out}: ${err instanceof Error ? err.message : String(err)}`, 1);
      }
    }

    process.stdout.write(report(snapshot, built.board, built.radar, opts, dashboardFiles.length, shots.length, out));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  run();
} catch (err) {
  const debugArg = process.argv.some((a) => a === '--debug' || a === '--debug=true' || a === '--debug=1');
  const debug = debugArg || process.env.TOKEN_RADAR_DEBUG === '1';
  const code = err instanceof EntryError ? err.code : err instanceof SnapshotError ? 2 : err instanceof DossierError ? 1 : 1;
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`token radar: ${message}\n`);
  if (debug && err instanceof Error && err.stack !== undefined) process.stderr.write(`${err.stack}\n`);
  process.exit(code);
}
