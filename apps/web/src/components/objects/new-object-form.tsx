'use client';

import { OBJECT_TYPES as TYPES } from '@timeline/shared/objects/types';
import { LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useReducer, useRef, useTransition, type SyntheticEvent } from 'react';

import { createObjectAction } from '@/app/actions/objects';
import { DueDateDisplay } from '@/components/due-date-display';
import { ProjectPicker } from '@/components/tasks/project-picker';
import { isSchedulableObjectType } from '@/lib/due-dates';
import { notifyAction } from '@/lib/notify';

const EMPTY_PROJECTS: { id: string; label: string }[] = [];

interface FormState {
  nameError: string | null;
  type: (typeof TYPES)[number];
  name: string;
  dueAt: string;
  projectId: string;
  projectLabel: string;
}

export function NewObjectForm({
  projects = EMPTY_PROJECTS,
  defaultProjectId = '',
  defaultType = 'task',
  returnTo,
}: {
  projects?: { id: string; label: string }[];
  defaultProjectId?: string;
  defaultType?: FormState['type'];
  returnTo?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [form, updateForm] = useReducer(
    (state: FormState, patch: Partial<FormState>) => ({ ...state, ...patch }),
    {
      nameError: null,
      type: defaultType,
      name: '',
      dueAt: '',
      projectId: defaultProjectId,
      projectLabel: projects.find((project) => project.id === defaultProjectId)?.label ?? '',
    },
  );
  const { nameError, type, name, dueAt, projectId, projectLabel } = form;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    const canonicalName = name.trim();
    if (!canonicalName) {
      updateForm({ nameError: 'Enter an object name.' });
      nameInputRef.current?.focus();
      return;
    }
    updateForm({ nameError: null });
    startTransition(async () => {
      const result = await notifyAction({
        id: 'object:create',
        loading: 'Creating object…',
        success: 'Object created',
        error: 'Couldn’t create object',
        run: () =>
          createObjectAction({
            type,
            canonicalName,
            ...(isSchedulableObjectType(type) && dueAt
              ? { dueAt: new Date(`${dueAt}T00:00:00.000Z`).toISOString() }
              : {}),
            ...(type === 'task' && projectId ? { parentObjectId: projectId } : {}),
          }),
      });
      if (result.error) return;
      if ('id' in result && result.id) router.push(returnTo ?? `/app/objects/${result.id}`);
    });
  }

  return (
    <form
      className="w-full max-w-2xl space-y-6 rounded-sm border border-border bg-surface p-5 sm:p-8"
      noValidate
      onSubmit={submit}
      aria-busy={pending}
    >
      <label className="block" htmlFor="object-type">
        <span className="mb-1 block text-xs text-fg-muted">Object type</span>
        <select
          id="object-type"
          name="type"
          value={type}
          onChange={(e) => {
            updateForm({ type: e.target.value as (typeof TYPES)[number] });
          }}
          className="w-full rounded-sm border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
        >
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t.charAt(0).toUpperCase() + t.slice(1).replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </label>

      <div>
        <label className="block" htmlFor="object-name">
          <span className="mb-1 block text-xs text-fg-muted">
            Name <span aria-hidden="true">(required)</span>
          </span>
          <input
            ref={nameInputRef}
            id="object-name"
            name="canonicalName"
            required
            value={name}
            onChange={(e) => {
              const nextName = e.target.value;
              updateForm({
                name: nextName,
                ...(nextName.trim() ? { nameError: null } : {}),
              });
            }}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'object-name-error' : undefined}
            className="w-full rounded-sm border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
            placeholder={objectNameExample(type)}
          />
        </label>
        {nameError ? (
          <p id="object-name-error" role="alert" className="mt-1 text-xs text-danger">
            {nameError}
          </p>
        ) : null}
      </div>
      {isSchedulableObjectType(type) ? (
        <div className="grid gap-5 sm:grid-cols-2">
          {type === 'task' ? (
            <div>
              <span className="mb-1 block text-xs text-fg-muted">Project (optional)</span>
              <ProjectPicker
                value={projectId || null}
                selectedLabel={projectLabel}
                projects={projects}
                onValueChange={(project) => {
                  updateForm({
                    projectId: project?.id ?? '',
                    projectLabel: project?.label ?? '',
                  });
                }}
              />
            </div>
          ) : null}
          <label className="block" htmlFor="object-due-at">
            <span className="mb-1 block text-xs text-fg-muted">Due date (optional)</span>
            <input
              id="object-due-at"
              name="dueAt"
              type="date"
              value={dueAt}
              onChange={(e) => {
                updateForm({ dueAt: e.target.value });
              }}
              className="w-full rounded-sm border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
            />
            {dueAt ? (
              <DueDateDisplay value={dueAt} variant="field-hint" className="mt-1 block" />
            ) : null}
          </label>
        </div>
      ) : null}
      <div className="flex items-center gap-4 border-t border-border pt-5">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-sm bg-signal px-3 text-sm font-medium text-signal-fg transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-progress disabled:opacity-60"
        >
          Create object
          {pending ? (
            <>
              <LoaderCircle
                className="size-4 animate-spin motion-reduce:animate-none"
                aria-hidden
              />
              <span className="sr-only">Creating</span>
            </>
          ) : null}
        </button>
        <Link href={returnTo ?? '/app/objects'} className="text-sm text-fg-muted hover:text-fg">
          Cancel
        </Link>
      </div>
    </form>
  );
}

function objectNameExample(type: string): string {
  const examples: Record<string, string> = {
    task: 'e.g. Prepare the launch checklist',
    person: 'e.g. Morgan Lee',
    company: 'e.g. Northwind',
  };
  return examples[type] ?? 'Give this record a clear name';
}
