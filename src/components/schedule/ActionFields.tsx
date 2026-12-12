"use client";

import { type ReactNode, useId } from "react";
import { type PoolTool, RETRIES_MAX } from "@/lib/schedule";
import {
  type ActionForm,
  deliveryAt,
  type Frequency,
  frequencyOf,
  nextWeekdayDate,
  type Span,
  scheduleSentence,
  slugify,
  spanLabel,
  untilLabel,
  WEEKDAY_NAMES,
  weekdayOf,
  withFrequency,
} from "@/lib/schedule-form";

type Change = (change: Partial<ActionForm>) => void;

// A labelled field with its hint and, when something is wrong, the reason under it.
export const Field = ({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
}) => (
  <div className={`field${error ? " invalid" : ""}`}>
    <label htmlFor={htmlFor}>{label}</label>
    {children}
    {hint && !error && <p className="field-hint">{hint}</p>}
    {error && (
      <p className="field-error" role="alert">
        {error}
      </p>
    )}
  </div>
);

// A length of time as days, hours and minutes.
const SpanInput = ({
  value,
  onChange,
  label,
  disabled,
}: {
  value: Span;
  onChange: (next: Span) => void;
  label: string;
  disabled?: boolean;
}) => {
  const set = (key: keyof Span) => (event: { target: { value: string } }) => {
    const n = Math.max(0, Math.floor(Number(event.target.value) || 0));
    onChange({ ...value, [key]: n });
  };
  return (
    <fieldset className="span-input" disabled={disabled} aria-label={label}>
      {(
        [
          ["days", "days", 99999],
          ["hours", "hours", 23],
          ["minutes", "min", 59],
        ] as const
      ).map(([key, unit, max]) => (
        <label key={key}>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={max}
            value={value[key]}
            onChange={set(key)}
            aria-label={`${label}: ${unit}`}
          />
          <span>{unit}</span>
        </label>
      ))}
    </fieldset>
  );
};

/** What it does. A new action shows only the task; an existing one also has its name and system prompt here. */
export const WhatFields = ({
  form,
  onChange,
  errors,
  showAll,
}: {
  form: ActionForm;
  onChange: Change;
  errors: Record<string, string>;
  showAll: boolean;
}) => {
  const uid = useId();
  return (
    <div className="fields">
      {showAll && (
        <Field label="Name" htmlFor={`${uid}-name`} error={errors.name}>
          <input
            id={`${uid}-name`}
            type="text"
            value={form.name}
            maxLength={120}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
      )}
      <Field
        label={showAll ? "Task" : "What should it do?"}
        htmlFor={`${uid}-task`}
        error={errors.task}
        hint="It works from what the model knows: it can't browse the web or read files yet. Each run starts fresh and saves its answer."
      >
        <textarea
          id={`${uid}-task`}
          rows={showAll ? 4 : 3}
          value={form.task}
          placeholder="Write a short, upbeat note to start my morning."
          onChange={(e) => onChange({ task: e.target.value })}
        />
      </Field>
      {showAll && (
        <Field
          label="System prompt"
          htmlFor={`${uid}-prompt`}
          error={errors.instructions}
          hint="How the sub agent behaves on every run. It remembers nothing from earlier runs."
        >
          <textarea
            id={`${uid}-prompt`}
            rows={4}
            value={form.instructions}
            onChange={(e) => onChange({ instructions: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
};

const FREQUENCIES: { value: Frequency; label: string }[] = [
  { value: "once", label: "Once" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "custom", label: "Custom" },
];

/** When: how often, at what time, from which day, said in a sentence as it is edited. */
export const WhenFields = ({
  form,
  onChange,
  errors,
  now,
  locked = false,
}: {
  form: ActionForm;
  onChange: Change;
  errors: Record<string, string>;
  now: Date;
  locked?: boolean;
}) => {
  const uid = useId();
  const frequency = frequencyOf(form);
  const first = deliveryAt(form.deliverDate, form.deliverTime);
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const weekday = weekdayOf(form.deliverDate) ?? 1;

  return (
    <div className="fields">
      <fieldset className="segmented" disabled={locked}>
        <legend className="sr-only">How often</legend>
        {FREQUENCIES.map(({ value, label }) => (
          <label key={value}>
            <input
              type="radio"
              name={`${uid}-frequency`}
              checked={frequency === value}
              onChange={() => onChange(withFrequency(form, value))}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>

      <div className="field-row">
        <Field label="At" htmlFor={`${uid}-time`}>
          <input
            id={`${uid}-time`}
            type="time"
            value={form.deliverTime}
            disabled={locked}
            onChange={(e) => onChange({ deliverTime: e.target.value })}
          />
        </Field>
        {frequency === "weekly" ? (
          <Field label="On" htmlFor={`${uid}-day`} error={errors.deliver}>
            <select
              id={`${uid}-day`}
              value={weekday}
              disabled={locked}
              onChange={(e) =>
                onChange({
                  deliverDate: nextWeekdayDate(
                    now,
                    Number(e.target.value),
                    form.deliverTime,
                  ),
                })
              }
            >
              {WEEKDAY_NAMES.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field
            label={frequency === "once" ? "On" : "Starting"}
            htmlFor={`${uid}-date`}
            error={errors.deliver}
          >
            <input
              id={`${uid}-date`}
              type="date"
              min={today}
              value={form.deliverDate}
              disabled={locked}
              onChange={(e) => onChange({ deliverDate: e.target.value })}
            />
          </Field>
        )}
      </div>

      {frequency === "custom" && (
        <Field label="Repeat every" error={errors.every}>
          <SpanInput
            label="Repeat every"
            value={form.every}
            disabled={locked}
            onChange={(every) => onChange({ every })}
          />
        </Field>
      )}
      {errors.every && frequency !== "custom" && (
        <p className="field-error" role="alert">
          {errors.every}
        </p>
      )}

      <p className="when-sentence">
        {scheduleSentence(form, now)}
        {first && first.getTime() > now.getTime() && (
          <span className="muted">
            {" "}
            · first run {untilLabel(first.getTime() - now.getTime())}
          </span>
        )}
      </p>
    </div>
  );
};

/** Everything else: the settings most people never touch. */
export const AdvancedFields = ({
  form,
  onChange,
  errors,
  tools,
  mode,
  locked = false,
  showPrompt,
}: {
  form: ActionForm;
  onChange: Change;
  errors: Record<string, string>;
  tools: PoolTool[];
  mode: "create" | "edit";
  locked?: boolean;
  /** A new action keeps its name and system prompt here; an existing one has them under "What it does". */
  showPrompt: boolean;
}) => {
  const uid = useId();
  const toggleTool = (name: string) =>
    onChange({
      tools: form.tools.includes(name)
        ? form.tools.filter((t) => t !== name)
        : [...form.tools, name],
    });

  return (
    <div className="fields">
      {showPrompt && (
        <>
          <Field
            label="Name"
            htmlFor={`${uid}-name`}
            error={errors.name}
            hint="Left empty, it is made from the task."
          >
            <input
              id={`${uid}-name`}
              type="text"
              value={form.name}
              maxLength={120}
              onChange={(e) => onChange({ name: e.target.value })}
            />
          </Field>
          <Field
            label="System prompt"
            htmlFor={`${uid}-prompt`}
            hint="How the sub agent behaves on every run. Left empty, a plain default is used."
          >
            <textarea
              id={`${uid}-prompt`}
              rows={3}
              value={form.instructions}
              onChange={(e) => onChange({ instructions: e.target.value })}
            />
          </Field>
        </>
      )}

      <Field
        label="Head start"
        error={errors.lead}
        hint={`The run starts ${spanLabel(form.lead)} before the time above, so its result is ready on time. A quick job needs about 10 minutes; longer work needs more.`}
      >
        <SpanInput
          label="Start the run before the delivery time"
          value={form.lead}
          disabled={locked}
          onChange={(lead) => onChange({ lead })}
        />
      </Field>

      <Field
        label="Tools"
        hint="What the sub agent may use while it works. With none it answers from what the model knows."
      >
        {tools.length === 0 ? (
          <p className="field-hint">No tools are available yet.</p>
        ) : (
          <ul className="tool-picks">
            {tools.map((tool) => (
              <li key={tool.name}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={form.tools.includes(tool.name)}
                    onChange={() => toggleTool(tool.name)}
                  />
                  <span>
                    <code>{tool.name}</code>
                    {tool.description && <small>{tool.description}</small>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Field>

      <div className="field-row">
        <Field
          label="Retries"
          htmlFor={`${uid}-retries`}
          error={errors.retries}
          hint="Extra tries if a run fails for a reason that may pass."
        >
          <input
            id={`${uid}-retries`}
            type="number"
            min={0}
            max={RETRIES_MAX}
            value={form.retries}
            onChange={(e) =>
              onChange({ retries: Math.floor(Number(e.target.value) || 0) })
            }
          />
        </Field>
        <Field
          label="Time limit (minutes)"
          htmlFor={`${uid}-limit`}
          error={errors.limit}
          hint="Empty uses the app's own limit (15 minutes)."
        >
          <input
            id={`${uid}-limit`}
            type="text"
            inputMode="decimal"
            value={form.limitMinutes}
            placeholder="none"
            onChange={(e) => onChange({ limitMinutes: e.target.value })}
          />
        </Field>
      </div>

      <Field
        label="If the app was not running at that time"
        htmlFor={`${uid}-missed`}
        error={errors.onMissed}
      >
        <select
          id={`${uid}-missed`}
          value={form.onMissed}
          onChange={(e) =>
            onChange({ onMissed: e.target.value as ActionForm["onMissed"] })
          }
        >
          <option value="ask">Let me choose (run it or skip it)</option>
          <option value="run">Run it as soon as the app is back</option>
          <option value="skip">Skip it and wait for the next time</option>
        </select>
      </Field>

      <Field
        label="Persona"
        htmlFor={`${uid}-role`}
        hint="Optional: a short label for the sub agent, such as “analyst”."
      >
        <input
          id={`${uid}-role`}
          type="text"
          value={form.role}
          maxLength={200}
          onChange={(e) => onChange({ role: e.target.value })}
        />
      </Field>

      {mode === "create" && (
        <Field
          label="ID"
          htmlFor={`${uid}-id`}
          hint="Optional. Lowercase letters, numbers and dashes; six random characters are added."
        >
          <input
            id={`${uid}-id`}
            type="text"
            value={form.id}
            maxLength={48}
            placeholder={slugify(
              form.name || form.task.slice(0, 40) || "action",
            )}
            onChange={(e) => onChange({ id: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
};
