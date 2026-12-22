import type * as taskCategories from '@timeline/shared/task-categories';

/** Classifies a batch by answering each task with a single-task fixture. */
export function eachTaskCategory(
  classify: (
    packet: Parameters<typeof taskCategories.classifyTaskCategory>[0],
  ) => ReturnType<typeof taskCategories.classifyTaskCategory>,
): typeof taskCategories.classifyTaskCategories {
  return (items) =>
    Promise.all(items.map(async ({ key, packet }) => ({ key, ...(await classify(packet)) })));
}
