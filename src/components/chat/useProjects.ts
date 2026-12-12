"use client";

import { useCallback, useEffect, useState } from "react";
import type { Project } from "@/lib/projects";

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: string;
  } | null;
  return body?.error ?? `The server answered ${res.status}.`;
}

/** The projects (folders the Main Agent works in), kept in step with the server, with add and remove. */
export function useProjects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/projects", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { projects: Project[] };
      setProjects(body.projects);
      setReady(true);
    } catch {
      // offline: the list stays as it was
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Adds a folder; out: the project, or the reason it was refused. */
  const add = useCallback(
    async (path: string): Promise<{ project?: Project; error?: string }> => {
      try {
        const res = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        });
        if (!res.ok) return { error: await errorOf(res) };
        const { project } = (await res.json()) as { project: Project };
        setProjects((all) =>
          all.some((p) => p.id === project.id) ? all : [...all, project],
        );
        return { project };
      } catch {
        return { error: "Could not reach the server. Is it still running?" };
      }
    },
    [],
  );

  const remove = useCallback(async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) return false;
      setProjects((all) => all.filter((p) => p.id !== id));
      return true;
    } catch {
      return false;
    }
  }, []);

  return { projects, ready, add, remove };
}
