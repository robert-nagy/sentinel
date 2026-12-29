import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { normalizeIssueId } from '../core/branch-namer.js';
import {
  DEFAULT_MAX_COMMENT,
  DesignError,
  NOTES_FILE,
  NOTES_TEMPLATE,
  PROTOTYPE_FILE,
  isPreviewName,
  packageDesign,
  parseIssueSnapshot,
  restoreDesign,
  type IssueSnapshot,
} from '../core/design.js';
import { ExitCode } from '../core/exit-codes.js';
import { findRepoRoot } from '../core/repo.js';
import { StateStore } from '../core/state.js';
import { collect } from './branch.js';
import type { CliDeps } from './deps.js';
import { parseUploads } from './issue.js';
import { guarded } from './safe.js';

/** `.sentinel/state/design/<issue>/`, inside the folder that ignores itself in git. */
async function workspaceFor(deps: CliDeps, rawId: string): Promise<{ id: string; dir: string }> {
  const id = normalizeIssueId(rawId);
  const root = (await findRepoRoot(deps.cwd, deps.files)) ?? deps.cwd;
  const store = new StateStore(root);
  await store.ensureDir();
  return { id, dir: join(store.dir, 'design', id) };
}

async function readSnapshot(deps: CliDeps, file: string): Promise<IssueSnapshot> {
  const text = await deps.files.readText(resolve(deps.cwd, file));
  if (text === undefined) throw new DesignError(`issue file not found: ${file}`);
  return parseIssueSnapshot(text, file);
}

/** Top-level files of a directory, in name order. */
async function filesIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new DesignError(`folder not found: ${dir}`);
    }
    throw error;
  }
}

export function registerDesign(program: Command, deps: CliDeps): void {
  const design = program
    .command('design')
    .description('UI/UX designs: package an approved one for the issue, and restore it from there');

  design
    .command('new')
    .description('Create the private, git-ignored workspace for an issue with the notes template')
    .argument('<issue-id>', 'issue the design belongs to')
    .option('--json', 'output machine-readable JSON')
    .action(
      guarded(deps, async (rawId: string, options: { json?: boolean }) => {
        const { dir } = await workspaceFor(deps, rawId);
        const drafts = join(dir, 'drafts');
        await mkdir(drafts, { recursive: true });
        const notes = join(dir, NOTES_FILE);
        let alreadyExisted = false;
        try {
          await writeFile(notes, NOTES_TEMPLATE, { encoding: 'utf8', flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          alreadyExisted = true;
        }
        const result = { dir, drafts, notes, prototype: join(dir, PROTOTYPE_FILE), alreadyExisted };
        deps.stdout(options.json === true ? JSON.stringify(result, null, 2) : dir);
      }),
    );

  design
    .command('package')
    .description(
      'Check the approved design and write the comments and files to publish on the issue; exit 2 to fix it',
    )
    .argument('<issue-id>', 'issue the design belongs to')
    .requiredOption('--issue-file <file>', 'the issue as JSON: {"body", "comments"}')
    .requiredOption('--approval <words>', "the user's own words approving this revision")
    .option('--tracker-uploads', 'the tracker can store any file through your tools')
    .option('--upload-kinds <kinds>', 'only these kinds can be uploaded, e.g. image,video', collect)
    .option(
      '--max-comment <characters>',
      'longest comment the tracker takes',
      String(DEFAULT_MAX_COMMENT),
    )
    .option('--json', 'output machine-readable JSON')
    .action(
      guarded(
        deps,
        async (
          rawId: string,
          options: {
            issueFile: string;
            approval: string;
            trackerUploads?: boolean;
            uploadKinds?: string[];
            maxComment: string;
            json?: boolean;
          },
        ) => {
          const { id, dir } = await workspaceFor(deps, rawId);
          const snapshot = await readSnapshot(deps, options.issueFile);
          const names = await filesIn(dir);
          const known = names.filter(
            (n) => n === PROTOTYPE_FILE || n === NOTES_FILE || isPreviewName(n),
          );
          const ignored = names.filter((n) => !known.includes(n));
          const files = await Promise.all(
            known.map(async (name) => ({
              name,
              bytes: new Uint8Array(await readFile(join(dir, name))),
            })),
          );
          const result = packageDesign({
            issue: id,
            issueBody: snapshot.body,
            approval: options.approval,
            files,
            uploads: parseUploads(options),
            now: deps.now(),
            maxComment: Number(options.maxComment),
          });
          if (!result.ok) {
            deps.stdout(
              options.json === true
                ? JSON.stringify({ ...result, ignored }, null, 2)
                : [
                    `${String(result.problems.length)} problem(s) to fix, then package again:`,
                    ...result.problems.map((p) => `  - ${p}`),
                    ...ignored.map((n) => `ignored  ${n}`),
                  ].join('\n'),
            );
            deps.setExitCode(ExitCode.Refine);
            return;
          }
          const out = join(dir, 'publish', result.revision);
          await rm(out, { recursive: true, force: true });
          await mkdir(out, { recursive: true });
          const comments: string[] = [];
          for (const [i, body] of result.comments.entries()) {
            const path = join(out, `comment-${String(i + 1).padStart(2, '0')}.md`);
            await writeFile(path, `${body}\n`, 'utf8');
            comments.push(path);
          }
          const place = async <T extends { name: string; publishedName: string }>(file: T) => {
            const path = join(out, file.publishedName);
            await copyFile(join(dir, file.name), path);
            return { ...file, path };
          };
          const uploads = await Promise.all(result.uploads.map(place));
          const pending = await Promise.all(result.pending.map(place));
          deps.stdout(
            options.json === true
              ? JSON.stringify(
                  { ok: true, revision: result.revision, comments, uploads, pending, ignored },
                  null,
                  2,
                )
              : [
                  `packaged ${result.revision} (not published yet)`,
                  ...comments.map((p) => `comment  ${p}`),
                  ...uploads.map((f) => `upload   ${f.path}`),
                  ...pending.map((f) => `pending  ${f.path}  ${f.reason}`),
                  ...ignored.map((n) => `ignored  ${n}`),
                ].join('\n'),
          );
        },
      ),
    );

  design
    .command('restore')
    .description(
      'Rebuild and check the approved design from the issue; exit 0 when it is complete and current, else 2',
    )
    .argument('<issue-id>', 'issue the design belongs to')
    .requiredOption('--issue-file <file>', 'the issue as JSON: {"body", "comments"}')
    .option('--author <login>', 'who may approve a design (repeatable)', collect)
    .option('--local', 'the issue is from the local tracker, whose comments have no author')
    .option('--attachments <dir>', "folder with the issue's downloaded attachments")
    .option('--json', 'output machine-readable JSON')
    .action(
      guarded(
        deps,
        async (
          rawId: string,
          options: {
            issueFile: string;
            author?: string[];
            local?: boolean;
            attachments?: string;
            json?: boolean;
          },
        ) => {
          const { dir } = await workspaceFor(deps, rawId);
          const snapshot = await readSnapshot(deps, options.issueFile);
          const attachments = new Map<string, Uint8Array>();
          const from =
            options.attachments === undefined ? undefined : resolve(deps.cwd, options.attachments);
          if (from !== undefined) {
            for (const name of await filesIn(from)) {
              if (name.startsWith('design-')) {
                attachments.set(name, new Uint8Array(await readFile(join(from, name))));
              }
            }
          }
          const restored = restoreDesign({
            snapshot,
            authors: options.author?.map((a) => a.trim()),
            anonymous: options.local === true,
            attachments,
          });
          const files: { name: string; path?: string; url?: string }[] = [];
          if (restored.revision !== undefined && restored.texts.size > 0) {
            // Names come from the manifest, whose schema allows no path separators.
            const out = join(dir, 'approved', restored.revision);
            await rm(out, { recursive: true, force: true });
            await mkdir(out, { recursive: true });
            for (const [name, text] of restored.texts) {
              const path = join(out, name);
              await writeFile(path, text, 'utf8');
              files.push({ name, path });
            }
          }
          for (const image of restored.images) {
            files.push({
              name: image.name,
              ...(image.attachment === undefined || from === undefined
                ? {}
                : { path: join(from, image.attachment) }),
              ...(image.url === undefined ? {} : { url: image.url }),
            });
          }
          const { state, revision, approvedAt, approval, missing, changes } = restored;
          const { earlier, ignoredAuthors } = restored;
          deps.stdout(
            options.json === true
              ? JSON.stringify(
                  {
                    state,
                    revision,
                    approvedAt,
                    approval,
                    files,
                    missing,
                    changes,
                    earlier,
                    ignoredAuthors,
                  },
                  null,
                  2,
                )
              : [
                  revision === undefined ? state : `${state} ${revision}`,
                  ...files.map((f) => `  ${f.name}  ${f.path ?? f.url ?? ''}`),
                  ...missing.map((m) => `  missing: ${m}`),
                  ...changes.map((c) => `  changed since approval: ${c}`),
                  ...ignoredAuthors.map((a) => `  ignored a design comment by ${a}`),
                ].join('\n'),
          );
          if (state !== 'current') deps.setExitCode(ExitCode.Refine);
        },
      ),
    );
}
