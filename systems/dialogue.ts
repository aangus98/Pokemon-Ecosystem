import type { ActionRecord } from "../engine/actions.js";

/** A prototype exchange consumes one minute and makes no mechanical promises.
 * Exact quotes are historical evidence of speech, not objective world facts. */
export const DIALOGUE_DURATION=60;
export function validWords(value:unknown):value is string {
  return typeof value==="string" && value.trim().length>0 && value.length<=2000 && !value.includes("\0");
}
export function dialogueTranscript(record:ActionRecord) {
  const request=record.action.request;
  if(request.kind!=="dialogue"||record.status!=="succeeded")return undefined;
  return {
    actionId:record.action.id,playerId:request.actorId,npcId:request.npcId,
    locationId:record.action.originId,spokenAt:record.endedAt,
    playerWords:request.playerWords,npcWords:request.npcWords,
    classification:"utterance_not_verified_fact" as const
  };
}
