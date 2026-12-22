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
  const result = await runStructuredTask(
    {
      stage: 'task_category.classify_batch',
      schema: taskCategoryBatchClassificationSchema,
      normalizeOutput: normalizeTaskCategoryModelJson,
      instructions: TASK_CATEGORY_SYSTEM_PROMPT,
      model: deps.modelId ?? TIMELINE_MODELS.taskCategorization.id,
    },
    { prompt: buildTaskCategoryBatchPrompt(items), abortSignal: deps.abortSignal },
    { chatStructured: deps.chatStructured },
  );
  const seen = new Set<string>();
  const predictions: TaskCategoryBatchPrediction[] = [];
  for (const prediction of result.object.predictions) {
    if (!keys.has(prediction.key)) continue;
    if (seen.has(prediction.key)) {
      throw new Error('Task category classification returned a duplicate proposal key');
    }
    seen.add(prediction.key);
    predictions.push({ ...prediction, model: result.model });
  }
  if (seen.size !== keys.size) {
    throw new Error(
      `Task category classification omitted ${String(keys.size - seen.size)} of ${String(keys.size)} proposals`,
    );
  }
  return predictions;
}
