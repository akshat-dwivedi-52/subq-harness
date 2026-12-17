import { describe, expect, test } from "bun:test";
import { type Project, pickProject } from "./projects";

const project = (id: string): Project => ({
  id,
  name: id,
  path: `/work/${id}`,
  createdAt: 0,
});
const A = project("p-aaaaaaaa");
const B = project("p-bbbbbbbb");
const C = project("p-cccccccc");

describe("which project the Agentic Project side goes to", () => {
  test("the one the person was in last, if it is still there", () => {
    expect(
      pickProject([A, B, C], [{ projectId: C.id, updatedAt: 9 }], B.id),
    ).toBe(B.id);
  });

  test("a remembered project that was removed is not used: the one with the most recent chat is", () => {
    expect(
      pickProject(
        [A, B],
        [
          { projectId: A.id, updatedAt: 1 },
          { projectId: B.id, updatedAt: 5 },
          { projectId: C.id, updatedAt: 99 },
        ],
        C.id,
      ),
    ).toBe(B.id);
  });

  test("chats outside any project, and chats of removed projects, are not counted", () => {
    expect(
      pickProject(
        [A, B],
        [
          { projectId: null, updatedAt: 50 },
          { projectId: C.id, updatedAt: 60 },
          { projectId: A.id, updatedAt: 2 },
        ],
        null,
      ),
    ).toBe(A.id);
  });

  test("with no chats in any project it is the first project, and with no projects there is nothing to go to", () => {
    expect(pickProject([B, A], [], null)).toBe(B.id);
    expect(pickProject([], [{ projectId: A.id, updatedAt: 1 }], A.id)).toBe(
      undefined,
    );
  });
});
