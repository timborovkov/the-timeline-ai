import type * as objects from '@timeline/shared/objects/types';

export function relationshipDisplayLabel(input: {
  kind: string;
  sourceType: objects.ObjectType;
  otherType: objects.ObjectType;
}): string {
  if (
    input.kind === 'related' &&
    ((input.sourceType === 'person' && input.otherType === 'company') ||
      (input.sourceType === 'company' && input.otherType === 'person'))
  ) {
    return input.sourceType === 'person' ? 'Works at' : 'Contact';
  }
  if (input.kind === 'related') return 'Related';
  return input.kind.replace(/_/g, ' ');
}
