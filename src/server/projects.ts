// The projects of this app: folders on this computer where the Main Agent may work (see lib/projects.ts). One small file, `<home>/harness/projects.json`. Adding a folder checks that it
// exists and is a folder, resolves it to its real path (so a link cannot later point somewhere else), and refuses the top of the disk.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Browse, PROJECT_NAME_MAX, type Project } from "@/lib/projects";
import { HOME_DIR } from "./subq";

interface Index {
  version: 1;
  projects: Record<string, Omit<Project, "id">>;
}

/** A refusal with a reason the person can read (the route sends it back as the error). */
export class ProjectError extends Error {}

const MAX_FOLDERS = 500;

/** `~` and `~/x` mean the home folder; anything else must already be absolute. */
function expand(input: string): string {
  const text = input.trim();
  if (text === "~") return os.homedir();
  if (text.startsWith("~/")) return path.join(os.homedir(), text.slice(2));
  return text;
}

/** The real path of an existing folder (any folder: also what the folder browser may show). */
function realDir(input: string): string {
  const wanted = expand(input);
  if (!wanted) throw new ProjectError("Give the path of a folder.");
  if (!path.isAbsolute(wanted))
    throw new ProjectError(
      "The path must be absolute (it starts with / or ~/).",
    );
  let real: string;
  try {
    real = fs.realpathSync(wanted);
  } catch {
    throw new ProjectError(`There is no folder at ${wanted}.`);
  }
  if (!fs.statSync(real).isDirectory())
    throw new ProjectError(`${real} is a file, not a folder.`);
  return real;
}

/** The real path of an existing folder, or a reason why it cannot be a project. */
export function realFolder(input: string): string {
  const real = realDir(input);
  if (path.parse(real).root === real)
    throw new ProjectError(
      "A project cannot be the top of the disk. Choose a folder inside it.",
    );
  return real;
}

/** The project store of one home folder. The app uses `projects` below; tests make their own over a temp folder. */
export function createProjectStore(home: string) {
  const file = path.join(home, "harness", "projects.json");

  function read(): Index {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Index;
      if (raw && raw.version === 1 && typeof raw.projects === "object")
        return raw;
    } catch {
      // none yet, or unreadable: start empty (the folders themselves are untouched either way)
    }
    return { version: 1, projects: {} };
  }

  function write(index: Index): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(index)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  const list = (): Project[] =>
    Object.entries(read().projects)
      .map(([id, p]) => ({ id, ...p }))
      .sort((a, b) => a.createdAt - b.createdAt);

  return {
    list,

    /** One project; undefined when there is none with this id (or its folder is gone: then it is of no use). */
    get(id: string): Project | undefined {
      const p = read().projects[id];
      return p ? { id, ...p } : undefined;
    },

    /** Adds a folder as a project. The same folder twice gives the project it already is. Throws a ProjectError with the reason. */
    add(input: string, name?: string): Project {
      const real = realFolder(input);
      const index = read();
      const existing = Object.entries(index.projects).find(
        ([, p]) => p.path === real,
      );
      if (existing) return { id: existing[0], ...existing[1] };
      const label = (name ?? "").replace(/\s+/g, " ").trim();
      if (label.length > PROJECT_NAME_MAX)
        throw new ProjectError(
          `A project name is at most ${PROJECT_NAME_MAX} characters.`,
        );
      const id = `p-${crypto.randomUUID()}`;
      const project = {
        name: label || path.basename(real),
        path: real,
        createdAt: Date.now(),
      };
      index.projects[id] = project;
      write(index);
      return { id, ...project };
    },

    /** Forgets a project. Its folder and everything in it stay as they are; its chats stay too (without file access). */
    remove(id: string): boolean {
      const index = read();
      if (!index.projects[id]) return false;
      delete index.projects[id];
      write(index);
      return true;
    },

    /** The sub-folders of a folder, for the folder browser. Starts at the home folder. */
    browse(input?: string, showHidden = false): Browse {
      const dir = input?.trim() ? realDir(input) : os.homedir();
      const entries: { name: string; path: string }[] = [];
      let truncated = false;
      try {
        for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!showHidden && d.name.startsWith(".")) continue;
          const full = path.join(dir, d.name);
          // a link to a folder counts as a folder; a broken or unreadable one is skipped
          let isDir = d.isDirectory();
          if (d.isSymbolicLink()) {
            try {
              isDir = fs.statSync(full).isDirectory();
            } catch {
              isDir = false;
            }
          }
          if (!isDir) continue;
          if (entries.length >= MAX_FOLDERS) {
            truncated = true;
            break;
          }
          entries.push({ name: d.name, path: full });
        }
      } catch {
        throw new ProjectError(`Cannot read the folder ${dir}.`);
      }
      entries.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      );
      const parent = path.dirname(dir);
      return {
        path: dir,
        parent: parent === dir ? null : parent,
        home: os.homedir(),
        folders: entries,
        truncated,
      };
    },
  };
}

/** The app's projects, over the app's home folder. */
export const projects = createProjectStore(HOME_DIR);
