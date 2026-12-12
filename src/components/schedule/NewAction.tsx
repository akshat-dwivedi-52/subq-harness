"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import type { PoolTool, ScheduledAction } from "@/lib/schedule";
import {
  type ActionForm,
  blankForm,
  buildCreate,
  formFromTemplate,
  TEMPLATES,
  validateForm,
} from "@/lib/schedule-form";
import { AdvancedFields, WhatFields, WhenFields } from "./ActionFields";
import { api } from "./api";
import Disclosure from "./Disclosure";

/**
 * A new action in two questions: what should it do, and when. Starter ideas fill both in; everything else (name, system prompt, tools, retries...) is under "More options" and has
 * a sensible default. Nothing is sent until “Schedule it”; the server and the SDK have the last word and their message is shown as it is.
 */
const NewAction = ({
  tools,
  now,
  templateId,
  onCancel,
  onCreated,
}: {
  tools: PoolTool[];
  now: Date;
  /** A starter idea to begin from (`?t=` in the address). */
  templateId?: string | null;
  onCancel: () => void;
  onCreated: (action: ScheduledAction) => void;
}) => {
  const [form, setForm] = useState<ActionForm>(() => {
    const template = TEMPLATES.find((t) => t.id === templateId);
    return template ? formFromTemplate(template, now) : blankForm(now);
  });
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const errors = attempted ? validateForm(form, { kind: "create" }, now) : {};
  const change = (c: Partial<ActionForm>) => setForm((f) => ({ ...f, ...c }));

  const submit = async () => {
    setAttempted(true);
    if (Object.keys(validateForm(form, { kind: "create" }, now)).length > 0)
      return;
    const input = buildCreate(form, now);
    if (!input) return;
    setSaving(true);
    setError(undefined);
    try {
      onCreated((await api.create(input)).action);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <form
      className="detail narrow"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <header className="detail-head">
        <div>
          <h1>New scheduled action</h1>
          <p>
            Something the Main Agent does for you by itself. You can also just
            ask it in a chat: “every morning at 8, write me a quote”.
          </p>
        </div>
      </header>

      <section className="panel ideas" aria-label="Starter ideas">
        <h3>
          <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" /> Start
          from an idea
        </h3>
        <div className="chips">
          {TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className="idea-chip"
              onClick={() => setForm(formFromTemplate(template, now))}
            >
              {template.title}
            </button>
          ))}
        </div>
      </section>

      <section className="panel">
        <WhatFields
          form={form}
          onChange={change}
          errors={errors}
          showAll={false}
        />
      </section>

      <section className="panel">
        <h3>When</h3>
        <WhenFields form={form} onChange={change} errors={errors} now={now} />
      </section>

      <Disclosure
        title="More options"
        summary="name, system prompt, tools, retries…"
      >
        <AdvancedFields
          form={form}
          onChange={change}
          errors={errors}
          tools={tools}
          mode="create"
          showPrompt
        />
      </Disclosure>

      <footer className="detail-foot">
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          className="btn"
          onClick={onCancel}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? "Scheduling…" : "Schedule it"}
        </button>
      </footer>
    </form>
  );
};

export default NewAction;
