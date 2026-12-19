'use client';

import { boardImportDefinition } from '@timeline/db/integration-providers';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
      searchAvailable: z.boolean().optional(),
      createOption: z.enum(['separate', 'completed']).optional(),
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
        Activate a repository, issue team, or CRM pipeline for team capture first.{' '}
        <Link href="/app/connections/sources">Open shared sources</Link>
      </p>
    );
  const key = source.id + source.resource;
  const currentSettings = saved[key] ?? source.settings;
  const pipeline = boardImportDefinition(source.provider)?.flow === 'pipeline';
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
  const git = boardImportDefinition(source.provider)?.flow === 'repository';
  const config = importConfig(source, settings);
  const key = JSON.stringify(config);
  const canConfirm = preview && reviewed === key;
  const [matchSearch, setMatchSearch] = useState<Record<string, string>>({});
  async function submit(action: 'preview' | 'confirm', searches = matchSearch) {
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/team/board-imports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          config: { ...config, matchSearch: searches },
          revision: preview?.revision,
          choices,
        }),
      });
      const data: unknown = await response.json();
      if (!response.ok) {
        const result = z.object({ error: z.string() }).safeParse(data);
        throw new Error(result.success ? result.data.error : 'Could not load import.');
      }
      if (action === 'preview') {
        setPreview(previewResponse.parse(data));
        setReviewed(key);
        if (searches === matchSearch) setChoices({});
        setMatchSearch(searches);
      } else {
        setPreview(null);
        setMatchSearch({});
        setReviewed('');
        onSave(config);
        const { waiting } = z.object({ waiting: z.number().int().nonnegative() }).parse(data);
        if (waiting)
          setNotice(
            `Import saved. ${waiting} ${waiting === 1 ? 'record is' : 'records are'} waiting. Preview again to review outstanding matches.`,
          );
        else setNotice('Import saved. Future changes from this source will sync to the board.');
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
        ) : boardImportDefinition(source.provider)?.flow === 'issues' ? (
          <p>
            Preview this team’s issues and their matching tasks. After confirmation, Linear will
            control the linked tasks’ status.
          </p>
        ) : (
          <p>
            Preview the pipeline, choose a lane for each stage, then preview your matches. Future
            stage changes in the CRM will move the linked cards here.
          </p>
        )}
        {preview &&
          boardImportDefinition(source.provider)?.flow === 'pipeline' &&
          Object.entries(preview.stages).map(([id, label]) => (
            <label key={id} className="block">
              {label}
              <NativeSelect
                value={preview.lanes.some((lane) => lane.id === mapping[id]) ? mapping[id] : ''}
                onChange={(e) => {
                  const stageLanes = Object.fromEntries(
                    Object.entries({ ...mapping, [id]: e.target.value }).filter(
                      ([, lane]) => lane.length > 0,
                    ),
                  );
                  setSettings({ ...settings, stageLanes });
                }}
              >
                <option value="">
                  {mapping[id] && !preview.lanes.some((lane) => lane.id === mapping[id])
                    ? 'Mapped lane removed · choose a replacement'
                    : 'Choose a destination lane'}
                </option>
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
            pipeline={boardImportDefinition(source.provider)?.flow === 'pipeline'}
            mapping={mapping}
            choices={choices}
            setChoices={setChoices}
            search={(row, term) => void submit('preview', { ...matchSearch, [row]: term })}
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
  const git = boardImportDefinition(source.provider)?.flow === 'repository';
  return {
    integrationId: source.id,
    resource: source.resource,
    boardId: settings.boardId,
    projectId: git && settings.merges ? settings.projectId : null,
    issues: boardImportDefinition(source.provider)?.flow === 'issues' || (git && settings.issues),
    merges: git && settings.merges,
    history: git && settings.merges && settings.history,
    stageLanes:
      boardImportDefinition(source.provider)?.flow === 'pipeline' ? settings.stageLanes : {},
  };
}
function ImportReview({
  preview,
  pipeline,
  mapping,
  choices,
  setChoices,
  search,
  confirm,
}: {
  preview: Preview;
  pipeline: boolean;
  mapping: Record<string, string>;
  choices: Record<string, string>;
  setChoices: (choices: Record<string, string>) => void;
  search: (row: string, term: string) => void;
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
                  search={search}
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
            Object.keys(preview.stages).some(
              (stage) => !preview.lanes.some((lane) => lane.id === mapping[stage]),
            ))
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
  search,
  onChoose,
}: {
  row: Preview['rows'][number];
  choice: string;
  search: (row: string, term: string) => void;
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
      {row.searchAvailable && (
        <MatchSearch
          title={row.title}
          onSearch={(term) => {
            search(row.key, term);
          }}
        />
      )}
      {(row.candidates.length > 0 || row.createOption) && (
        <NativeSelect
          aria-label={'Match for ' + row.title}
          value={choice}
          onChange={(e) => {
            onChoose(e.target.value);
          }}
        >
          <option value="">Review later</option>
          {row.createOption && (
            <option value="create">
              {row.createOption === 'completed'
                ? 'Create completed task'
                : 'Create a separate record'}
            </option>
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

function MatchSearch({ title, onSearch }: { title: string; onSearch: (term: string) => void }) {
  const [term, setTerm] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="min-w-0">
        Find another record
        <Input
          type="search"
          aria-label={'Find another record for ' + title}
          maxLength={100}
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
          }}
        />
      </label>
      <Button
        type="button"
        variant="outline"
        disabled={term.trim().length < 2}
        onClick={() => {
          onSearch(term.trim());
        }}
      >
        Search matches
      </Button>
    </div>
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
