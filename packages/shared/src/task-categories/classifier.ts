import type { chatStructured } from '#src/llm/chat.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { runStructuredTask } from '#src/llm/structured-task.js';
import { normalizeTaskCategoryModelJson } from '#src/task-categories/model-output.js';
import {
  TASK_CATEGORY_BATCH_LIMIT,
  TASK_CATEGORY_SYSTEM_PROMPT,
  taskCategoryClassificationSchema,
  taskCategoryBatchClassificationSchema,
  buildTaskCategoryPrompt,
  buildTaskCategoryBatchPrompt,
  type TaskCategoryPacket,
  type TaskCategoryBatchItem,
  type TaskCategoryBatchPrediction,
} from '#src/task-categories/packet.js';
import type { TaskCategory } from '#src/task-categories/types.js';

export * from '#src/task-categories/packet.js';

export async function classifyTaskCategory(
  packet: TaskCategoryPacket,
  deps: {
    chatStructured?: typeof chatStructured;
    modelId?: string;
    abortSignal?: AbortSignal;
  } = {},
): Promise<{ category: TaskCategory; confidence: number; model: string }> {
  const result = await runStructuredTask(
    {
      stage: 'task_category.classify',
      schema: taskCategoryClassificationSchema,
      normalizeOutput: normalizeTaskCategoryModelJson,
      instructions: TASK_CATEGORY_SYSTEM_PROMPT,
      model: deps.modelId ?? TIMELINE_MODELS.taskCategorization.id,
      reasoningEffort: 'low',
    },
    { prompt: buildTaskCategoryPrompt(packet), abortSignal: deps.abortSignal },
    { chatStructured: deps.chatStructured },
  );
  return { ...result.object, model: result.model };
}

export async function classifyTaskCategories(
  items: readonly TaskCategoryBatchItem[],
  deps: {
    chatStructured?: typeof chatStructured;
    modelId?: string;
    abortSignal?: AbortSignal;
  } = {},
): Promise<TaskCategoryBatchPrediction[]> {
  if (items.length === 0) return [];
  if (items.length > TASK_CATEGORY_BATCH_LIMIT) {
    throw new Error(
      `Task category batches are limited to ${String(TASK_CATEGORY_BATCH_LIMIT)} tasks`,
    );
  }
  const keys = new Set<string>();
  for (const item of items) {
    if (!item.key || item.key.length > 100 || keys.has(item.key)) {
      throw new Error('Task category batch keys must be unique and between 1 and 100 characters');
    }
    keys.add(item.key);
  }
  const first = await classifyBatchOnce(items, deps);
  const omitted = items.filter((item) => !first.has(item.key));
  // A job retry replays a completed call with the same prompt, so an incomplete answer
  // would fail every attempt. Ask once more, with a different prompt, for what is missing.
  const second = omitted.length > 0 ? await classifyBatchOnce(omitted, deps, true) : first;
  const predictions = items.flatMap((item) => first.get(item.key) ?? second.get(item.key) ?? []);
  if (predictions.length !== items.length) {
    throw new Error(
      `Task category classification omitted ${String(items.length - predictions.length)} of ${String(items.length)} proposals`,
    );
  }
  return predictions;
}

/** Predictions by key; a key answered twice with different categories counts as unanswered. */
async function classifyBatchOnce(
  items: readonly TaskCategoryBatchItem[],
  deps: Parameters<typeof classifyTaskCategories>[1] & object,
  repeat = false,
): Promise<Map<string, TaskCategoryBatchPrediction>> {
  const prompt = buildTaskCategoryBatchPrompt(items);
  const result = await runStructuredTask(
    {
      stage: 'task_category.classify_batch',
      schema: taskCategoryBatchClassificationSchema,
      normalizeOutput: normalizeTaskCategoryModelJson,
      instructions: TASK_CATEGORY_SYSTEM_PROMPT,
      model: deps.modelId ?? TIMELINE_MODELS.taskCategorization.id,
      reasoningEffort: 'low',
    },
    {
      prompt: repeat
        ? `${prompt}\n\nAn earlier answer left these tasks out. Return a prediction for every key.`
        : prompt,
      abortSignal: deps.abortSignal,
    },
    { chatStructured: deps.chatStructured },
  );
  const keys = new Set(items.map((item) => item.key));
  const predictions = new Map<string, TaskCategoryBatchPrediction>();
  const conflicting = new Set<string>();
  for (const prediction of result.object.predictions) {
    if (!keys.has(prediction.key)) continue;
    const earlier = predictions.get(prediction.key);
    if (earlier && earlier.category !== prediction.category) conflicting.add(prediction.key);
    predictions.set(prediction.key, { ...prediction, model: result.model });
  }
  for (const key of conflicting) predictions.delete(key);
  return predictions;
}
