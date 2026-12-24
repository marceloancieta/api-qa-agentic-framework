// What calibration expects of each subject, and the comparison with what the graders found.

import { gradeDeterministic } from './deterministic.mjs';
import { MUTANTS } from './mutants.mjs';

/** The reviewed registry and its mutants, each with the grader meant to catch it. */
export const subjectsOf = (reviewed) => [
  { id: 'reviewed', defect: 'none', catcher: null, caseId: null, text: reviewed },
  ...MUTANTS.map(({ apply, ...mutant }) => ({ ...mutant, text: apply(reviewed) })),
];

/**
 * Grade one subject without a model: `{ grade, flags, ok }`. A deterministic mutant is caught only by
 * its own check, on its own case, with nothing else flagged; every other subject passes clean.
 */
export function checkSubject(subject, context) {
  const grade = gradeDeterministic(subject.text, context, `${subject.id}.md`);
  const flags = grade.checks.flatMap(({ id, findings }) =>
    findings.map((finding) => ({ check: id, ...finding })),
  );
  const ok =
    subject.catcher === 'deterministic'
      ? flags.length === 1 && flags[0].check === subject.check && flags[0].case === subject.caseId
      : flags.length === 0;
  return { grade, flags, ok };
}

/** True when the judge flagged the planted case and no other, or nothing in the reviewed registry. */
export function judgeAsExpected(subject, verdicts) {
  const flagged = verdicts.filter((verdict) => !verdict.pass);
  if (subject.catcher === null) return flagged.length === 0;
  return (
    flagged.length === 1 &&
    flagged[0].id === subject.caseId &&
    flagged[0].failed.includes(subject.question)
  );
}
