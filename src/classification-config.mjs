// Change these defaults, or override them using plain Archive Worker variables.
// Only the visible preview is classified, not sound, identity, or the entire video.
export const MATCH_LABEL = 'concert';
export const MATCH_INSTRUCTIONS = 'Is this clearly a live music concert or festival performance, showing a performer, concert stage, stage lighting or a crowd watching a live performance? Answer no for everyday scenes, sports, ordinary parties, movies on screens or ambiguous scenes. Require clear visual evidence.';

export const MODEL = '@cf/cloudflare/clef-flash';
export const MODEL_INPUT_NAME = 'clef-flash';
export const MODEL_CONTEXT = 'A single preview frame from a personal phone video. Classify only the visible scene.';
export const MATCH_THRESHOLD = 0.95;
export const NON_MATCH_THRESHOLD = 0.05;

export function classifierConfig(env={}) {
  const label=env.ARCHIVE_MATCH_LABEL??MATCH_LABEL;
  const instructions=env.ARCHIVE_MATCH_INSTRUCTIONS??MATCH_INSTRUCTIONS;
  if(typeof label!=='string'||!label.trim()||label.length>80||
     typeof instructions!=='string'||!instructions.trim()||instructions.length>1000) {
    throw new Error('invalid_classifier_config');
  }
  return {label:label.trim(),instructions:instructions.trim()};
}

// Cached answers, upload evidence and scan checkpoints must all be scoped to
// the same criteria, including changes to the model or confidence thresholds.
export async function classifierRevision(config=classifierConfig()) {
  const serialized=JSON.stringify([MODEL,MODEL_INPUT_NAME,MODEL_CONTEXT,
    config.label,config.instructions,MATCH_THRESHOLD,NON_MATCH_THRESHOLD,'noul']);
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(serialized));
  return 'visual-v1-'+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
