// A project is a folder on this computer where the Main Agent works: its file tools can read and change anything inside it, and nothing outside. Every chat started in a project
// belongs to it for good. Types and rules shared by the server and the page.

export interface Project {
  id: string;
  /** What the sidebar shows: the folder's name unless the person gave another. */
  name: string;
  /** The folder's real, absolute path (symbolic links resolved when it was added). */
  path: string;
  createdAt: number;
}

const ID = /^p-[A-Za-z0-9-]{8,64}$/;
export const isProjectId = (value: unknown): value is string =>
  typeof value === "string" && ID.test(value);

/** One folder of the folder browser in the "add a project" dialog. */
export interface BrowseEntry {
  name: string;
  path: string;
}
export interface Browse {
  /** The folder shown, and the one above it (null at the top). */
  path: string;
  parent: string | null;
  home: string;
  /** Its sub-folders, by name; hidden ones (starting with a dot) only when asked for. */
  folders: BrowseEntry[];
  truncated: boolean;
}

export const PROJECT_NAME_MAX = 80;
