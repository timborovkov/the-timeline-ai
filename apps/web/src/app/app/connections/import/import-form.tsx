'use client';

import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { statusLabel } from '@/lib/status-labels';

interface Option {
  id: string;
  name: string;
}
interface Destination extends Option {
  acceptsTasks: boolean;
  acceptsDeals: boolean;
}
interface Source {
  id: string;
  provider: string;
  resource: string;
  label: string | null;
  settings: {
    boardId: string;
    projectId: string | null;
    issues: boolean;
    merges: boolean;
    history: boolean;
    stageLanes: Record<string, string>;
  } | null;
}
const option = z.object({ id: z.string(), name: z.string() });
const match = option.extend({ status: z.string() });
const previewResponse = z.object({
  revision: z.string(),
  stages: z.record(z.string(), z.string()),
  lanes: z.array(option),
  rows: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      action: z.string(),
      reason: z.string(),
      matched: match.optional(),
      nextStatus: z.string().optional(),
      candidates: z.array(match),
    }),
  ),
});
type Preview = z.infer<typeof previewResponse>;
export function ImportForm({
  sources,
  boards,
  projects,
}: {
  sources: Source[];
  boards: Destination[];
  projects: Option[];
}) {
  const [sourceIndex, setSourceIndex] = useState(0);
  const [saved, setSaved] = useState<Record<string, NonNullable<Source['settings']>>>({});
  const source = sources[sourceIndex];
  if (!source)
    return (
      <p>
        Activate a GitHub repository, Linear team, or HubSpot pipeline for team capture first.{' '}
        <Link href="/app/connections/sources">Open shared sources</Link>
      </p>
    );
  const key = source.id + source.resource;
  const currentSettings = saved[key] ?? source.settings;
  const pipeline = source.provider === 'hubspot';
  const compatible = boards.filter((board) => (pipeline ? board.acceptsDeals : board.acceptsTasks));
  return (
    <div className="space-y-5">
      <label className="block">
        Source
        <NativeSelect
          value={sourceIndex}
          onChange={(e) => {
            setSourceIndex(Number(e.target.value));
          }}
        >
          {sources.map((s, i) => (
            <option key={s.id + s.resource} value={i}>
              {s.label ?? s.resource}
              {(saved[s.id + s.resource] ?? s.settings) ? ' · syncing' : ''}
            </option>
          ))}
        </NativeSelect>
      </label>
      {compatible.length &&
      (!currentSettings || compatible.some((board) => board.id === currentSettings.boardId)) ? (
        <SourceImport
          key={key}
          source={{ ...source, settings: currentSettings }}
          boards={compatible}
          projects={projects}
          onSave={(settings) => {
            setSaved((previous) => ({ ...previous, [key]: settings }));
          }}
        />
      ) : (
        <p>
          {currentSettings
            ? 'The synced board is unavailable for this import.'
            : `Choose or create a board that accepts ${pipeline ? 'deals' : 'tasks'}.`}{' '}
          <Link href="/app/boards">Open boards</Link>
        </p>
      )}
    </div>
  );
}
function SourceImport({
  onSave,
  source,
  boards,
  projects,
}: {
  source: Source;
  onSave: (settings: NonNullable<Source['settings']>) => void;
  boards: Option[];
  projects: Option[];
}) {
  const [settings, setSettings] = useState(
    () =>
      source.settings ?? {
        boardId: boards[0]?.id ?? '',
        projectId: null,
        issues: true,
        merges: false,
        history: false,
        stageLanes: {},
      },
  );
  const { boardId, projectId, issues, merges, stageLanes: mapping } = settings;
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const git = source.provider === 'github';
  const config = importConfig(source, settings);
  const key = JSON.stringify(config);
  const canConfirm = preview && reviewed === key;
  async function submit(action: 'preview' | 'confirm') {
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/team/board-imports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, config, revision: preview?.revision, choices }),
      });
      const data: unknown = await response.json();
      if (!response.ok) {
        const result = z.object({ error: z.string() }).safeParse(data);
        throw new Error(result.success ? result.data.error : 'Could not load import.');
      }
      if (action === 'preview') {
        setPreview(previewResponse.parse(data));
        setReviewed(key);
        setChoices({});
      } else {
        setPreview(null);
        setReviewed('');
        onSave(config);
        setNotice('Import saved. Future changes from this source will sync to the board.');
      }
    } catch (error) {
      setReviewed('');
      setNotice(error instanceof Error ? error.message : 'Could not load import.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-5">
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <label className="block">
          Destination board
          <NativeSelect
            disabled={Boolean(source.settings)}
            value={boardId}
            onChange={(e) => {
              setSettings({ ...settings, boardId: e.target.value, stageLanes: {} });
              setPreview(null);
            }}
          >
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </label>
        {git ? (
          <GitHubImportOptions settings={settings} onChange={setSettings} projects={projects} />
        ) : source.provider === 'linear' ? (
          <p>
            Preview this team’s issues and their matching tasks. After confirmation, Linear will
            control the linked tasks’ status.
          </p>
        ) : (
          <p>
            Preview the pipeline, choose a lane for each stage, then preview your matches. Future
            stage changes in HubSpot will move the linked cards here.
          </p>
        )}
        {preview &&
          source.provider === 'hubspot' &&
          Object.entries(preview.stages).map(([id, label]) => (
            <label key={id} className="block">
              {label}
              <NativeSelect
                value={mapping[id] ?? ''}
                onChange={(e) => {
                  const stageLanes = Object.fromEntries(
                    Object.entries({ ...mapping, [id]: e.target.value }).filter(
                      ([, lane]) => lane.length > 0,
                    ),
                  );
                  setSettings({ ...settings, stageLanes });
                }}
              >
                <option value="">Choose a destination lane</option>
                {preview.lanes.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ))}
        <Button
          type="button"
          variant="outline"
          disabled={busy || (git && ((!issues && !merges) || (merges && !projectId)))}
          onClick={() => void submit('preview')}
        >
          Preview import
        </Button>
        {canConfirm && (
          <ImportReview
            preview={preview}
            pipeline={source.provider === 'hubspot'}
            mapping={mapping}
            choices={choices}
            setChoices={setChoices}
            confirm={() => void submit('confirm')}
          />
        )}
      </fieldset>
      <p role="status">{busy ? 'Working…' : notice}</p>
      {source.settings && <Link href={`/app/boards/${source.settings.boardId}`}>Open board</Link>}
    </div>
  );
}

function importConfig(source: Source, settings: NonNullable<Source['settings']>) {
  const git = source.provider === 'github';
  return {
    integrationId: source.id,
    resource: source.resource,
    boardId: settings.boardId,
    projectId: git && settings.merges ? settings.projectId : null,
    issues: source.provider === 'linear' || (git && settings.issues),
    merges: git && settings.merges,
    history: git && settings.merges && settings.history,
    stageLanes: source.provider === 'hubspot' ? settings.stageLanes : {},
  };
}
function ImportReview({
  preview,
  pipeline,
  mapping,
  choices,
  setChoices,
  confirm,
}: {
  preview: Preview;
  pipeline: boolean;
  mapping: Record<string, string>;
  choices: Record<string, string>;
  setChoices: (choices: Record<string, string>) => void;
  confirm: () => void;
}) {
  return (
    <div className="space-y-4">
      {['Create', 'Link to existing', 'Review possible matches', 'Skipped'].map((group) => {
        const rows = preview.rows.filter((r) => r.action === group);
        return rows.length ? (
          <section key={group}>
            <h2 className="font-medium">
              {group} ({rows.length})
            </h2>
            <ul>
              {rows.map((row) => (
                <ReviewRow
                  key={row.key}
                  row={row}
                  choice={choices[row.key] ?? ''}
                  onChoose={(value) => {
                    setChoices({ ...choices, [row.key]: value });
                  }}
                />
              ))}
            </ul>
          </section>
        ) : null;
      })}
      {!preview.rows.length && (
        <p>No historical records match these options. Future matching records will sync.</p>
      )}
      {pipeline && !Object.keys(preview.stages).length && (
        <p>Waiting for the first pipeline sync. Preview again once capture finishes.</p>
      )}
      <Button
        type="button"
        disabled={
          pipeline &&
          (!Object.keys(preview.stages).length ||
            Object.keys(preview.stages).some((stage) => !mapping[stage]))
        }
        onClick={confirm}
      >
        Confirm and keep in sync
      </Button>
    </div>
  );
}

function ReviewRow({
  row,
  choice,
  onChoose,
}: {
  row: Preview['rows'][number];
  choice: string;
  onChoose: (choice: string) => void;
}) {
  const matched = row.matched ?? row.candidates.find((candidate) => candidate.id === choice);
  return (
    <li className="break-words py-1">
      {row.title}
      {row.reason && <span className="ml-2 text-fg-muted">{row.reason}</span>}
      {matched && <p>Timeline record: {matched.name}</p>}
      {row.nextStatus &&
        (matched !== undefined || row.action === 'Create' || choice === 'create') && (
          <p>
            Status:{' '}
            {matched && matched.status !== row.nextStatus
              ? statusLabel(matched.status) + ' → '
              : ''}
            {statusLabel(row.nextStatus)}
          </p>
        )}
      {row.candidates.length > 0 && (
        <NativeSelect
          aria-label={'Match for ' + row.title}
          value={choice}
          onChange={(e) => {
            onChoose(e.target.value);
          }}
        >
          <option value="">Review later</option>
          {row.reason === 'Confirm the matching record' && (
            <option value="create">Create a separate record</option>
          )}
          {row.candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </li>
  );
}

function GitHubImportOptions({
  settings,
  onChange,
  projects,
}: {
  settings: NonNullable<Source['settings']>;
  onChange: (settings: NonNullable<Source['settings']>) => void;
  projects: Option[];
}) {
  const { issues, merges, projectId, history } = settings;
  return (
    <div className="space-y-3">
      <label className="block">
        <input
          type="checkbox"
          checked={issues}
          onChange={(e) => {
            onChange({ ...settings, issues: e.target.checked });
          }}
        />{' '}
        Import issues as tasks and sync their status
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={merges}
          onChange={(e) => {
            onChange({ ...settings, merges: e.target.checked });
          }}
        />{' '}
        Track merged PRs as completed work
      </label>
      {merges && (
        <>
          {projects.length ? (
            <label className="block">
              Project for completed work
              <NativeSelect
                value={projectId ?? ''}
                onChange={(e) => {
                  onChange({ ...settings, projectId: e.target.value });
                }}
              >
                <option value="">Choose a project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ) : (
            <p>
              Completed pull requests need a project.{' '}
              <Link href="/app/objects/new?type=project&returnTo=%2Fapp%2Fconnections%2Fimport%3Fprovider%3Dgithub">
                Create a project
              </Link>
            </p>
          )}
          <label className="block">
            <input
              type="checkbox"
              checked={history}
              onChange={(e) => {
                onChange({ ...settings, history: e.target.checked });
              }}
            />{' '}
            Include past merges
          </label>
        </>
      )}
    </div>
  );
}
