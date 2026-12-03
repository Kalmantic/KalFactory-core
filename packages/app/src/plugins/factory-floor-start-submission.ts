export interface FactoryFloorStartSubmissionSlot {
  disabled: boolean;
  onSubmit: (input?: {
    attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }>;
  }) => void;
}

/**
 * A missing or disabled plugin start slot is not a successful send. Keeping
 * the host draft is safer than clearing text that has no recipient.
 */
export function submitFactoryFloorStart(
  slot: FactoryFloorStartSubmissionSlot | null,
  input: Parameters<FactoryFloorStartSubmissionSlot["onSubmit"]>[0],
  onAccepted: () => void,
  unavailableMessage: string,
): void {
  if (!slot || slot.disabled) throw new Error(unavailableMessage);
  slot.onSubmit(input);
  onAccepted();
}
