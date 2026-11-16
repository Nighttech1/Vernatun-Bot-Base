export type LessonAnnounceSession = {
  fileId?: string;
  text: string;
  at: number;
  pollQuestion?: string;
  pollOptions?: string[];
};

const awaitingDraftUntil = new Map<number, number>();
const awaitingPictureUntil = new Map<number, number>();
const awaitingBaseImageUntil = new Map<number, number>();
const awaitingTemplateInstructionUntil = new Map<number, number>();
const awaitingGenerationPromptReplaceUntil = new Map<number, number>();
const sessions = new Map<number, LessonAnnounceSession>();

export function getLessonAnnounceSession(uid: number): LessonAnnounceSession | undefined {
  return sessions.get(uid);
}

export function setLessonAnnounceSession(uid: number, s: LessonAnnounceSession): void {
  sessions.set(uid, s);
}

export function clearLessonAnnounceUser(uid: number): void {
  awaitingDraftUntil.delete(uid);
  awaitingPictureUntil.delete(uid);
  awaitingBaseImageUntil.delete(uid);
  awaitingTemplateInstructionUntil.delete(uid);
  awaitingGenerationPromptReplaceUntil.delete(uid);
  sessions.delete(uid);
}

export function setAwaitingDraft(uid: number, until: number): void {
  awaitingDraftUntil.set(uid, until);
}
export function deleteAwaitingDraft(uid: number): void {
  awaitingDraftUntil.delete(uid);
}
export function getAwaitingDraft(uid: number): number | undefined {
  return awaitingDraftUntil.get(uid);
}

export function setAwaitingPicture(uid: number, until: number): void {
  awaitingPictureUntil.set(uid, until);
}
export function deleteAwaitingPicture(uid: number): void {
  awaitingPictureUntil.delete(uid);
}
export function getAwaitingPicture(uid: number): number | undefined {
  return awaitingPictureUntil.get(uid);
}

export function setAwaitingBaseImage(uid: number, until: number): void {
  awaitingBaseImageUntil.set(uid, until);
}
export function deleteAwaitingBaseImage(uid: number): void {
  awaitingBaseImageUntil.delete(uid);
}
export function getAwaitingBaseImage(uid: number): number | undefined {
  return awaitingBaseImageUntil.get(uid);
}

export function setAwaitingTemplateInstruction(uid: number, until: number): void {
  awaitingTemplateInstructionUntil.set(uid, until);
}
export function deleteAwaitingTemplateInstruction(uid: number): void {
  awaitingTemplateInstructionUntil.delete(uid);
}
export function getAwaitingTemplateInstruction(uid: number): number | undefined {
  return awaitingTemplateInstructionUntil.get(uid);
}

export function setAwaitingGenerationPromptReplace(uid: number, until: number): void {
  awaitingGenerationPromptReplaceUntil.set(uid, until);
}
export function deleteAwaitingGenerationPromptReplace(uid: number): void {
  awaitingGenerationPromptReplaceUntil.delete(uid);
}
export function getAwaitingGenerationPromptReplace(uid: number): number | undefined {
  return awaitingGenerationPromptReplaceUntil.get(uid);
}
