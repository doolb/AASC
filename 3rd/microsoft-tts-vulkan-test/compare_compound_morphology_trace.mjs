import { readReferenceCapture } from './reference_compare.mjs';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { compareCompoundMorphologyTrace } from './compound_morphology_trace_compare.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供同次参考目录');
  readReferenceCapture(process.argv[2], { requireComplete: true });
  console.log(JSON.stringify({ ...compareCompoundMorphologyTrace(readCompoundCandidateReference(process.argv[2])), matched: true, scope: '原完整词形调用链；独立词形状态机未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
